import { spawn, type ChildProcess } from 'node:child_process';
import { filterCommandEnvironment } from '@weave/runtime';
import type { UserHookEvent, UserHookInput } from './schema.js';

/** Largest stdout or stderr kept from one Hook run. */
export const maxHookOutputBytes = 64 * 1024;
const killGraceMs = 1000;
const drainAfterExitMs = 300;

export interface HookRunOptions {
  readonly command: string;
  readonly cwd: string;
  /** Base environment; secrets are filtered like `run_command` does. */
  readonly baseEnvironment: NodeJS.ProcessEnv;
  readonly event: UserHookEvent;
  readonly sessionId: string;
  readonly input: UserHookInput;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal | undefined;
}

export interface HookRunResult {
  /** `null` when the process was killed or never started. */
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  /** Set when the shell could not be started. */
  readonly spawnError?: string | undefined;
  readonly stdout: string;
  readonly stderr: string;
  readonly truncated: boolean;
  readonly durationMs: number;
}

class BoundedText {
  readonly #chunks: Buffer[] = [];
  #size = 0;
  truncated = false;

  push(chunk: Buffer): void {
    const room = maxHookOutputBytes - this.#size;
    if (room <= 0) {
      this.truncated = true;
      return;
    }
    if (chunk.byteLength > room) {
      this.#chunks.push(chunk.subarray(0, room));
      this.#size += room;
      this.truncated = true;
      return;
    }
    this.#chunks.push(chunk);
    this.#size += chunk.byteLength;
  }

  text(): string {
    return Buffer.concat(this.#chunks).toString('utf8');
  }
}

function stopProcessTree(child: ChildProcess, signal: NodeJS.Signals): void {
  if (child.pid === undefined) return;
  if (process.platform === 'win32') {
    const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
      stdio: 'ignore',
      windowsHide: true,
    });
    killer.on('error', () => undefined);
    return;
  }
  try {
    process.kill(-child.pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
      // Already exited.
    }
  }
}

/**
 * Runs one Hook command. The shell is `/bin/sh -c` (`cmd /c` on Windows), the
 * working directory is `cwd`, the environment is the filtered base plus the
 * `WEAVE_HOOK_*` variables, and stdin carries the input JSON. A timeout or an
 * abort stops the whole process group. This never rejects.
 */
export function runHookCommand(options: HookRunOptions): Promise<HookRunResult> {
  const startedAt = Date.now();
  const environment = {
    ...filterCommandEnvironment(options.baseEnvironment),
    WEAVE_HOOK_EVENT: options.event,
    WEAVE_SESSION_ID: options.sessionId,
    WEAVE_PROJECT_DIR: options.cwd,
  };
  const windows = process.platform === 'win32';
  return new Promise((resolve) => {
    const stdout = new BoundedText();
    const stderr = new BoundedText();
    let timedOut = false;
    let settled = false;
    let exitCode: number | null = null;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    let drainTimer: ReturnType<typeof setTimeout> | undefined;

    const finish = (spawnError?: string): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutTimer);
      if (killTimer !== undefined) clearTimeout(killTimer);
      if (drainTimer !== undefined) clearTimeout(drainTimer);
      options.signal?.removeEventListener('abort', stop);
      resolve({
        exitCode,
        timedOut,
        ...(spawnError === undefined ? {} : { spawnError }),
        stdout: stdout.text(),
        stderr: stderr.text(),
        truncated: stdout.truncated || stderr.truncated,
        durationMs: Date.now() - startedAt,
      });
    };

    let child: ChildProcess;
    try {
      child = spawn(
        windows ? 'cmd' : '/bin/sh',
        windows ? ['/c', options.command] : ['-c', options.command],
        {
          cwd: options.cwd,
          env: environment,
          stdio: ['pipe', 'pipe', 'pipe'],
          detached: !windows,
          windowsHide: true,
        },
      );
    } catch (error: unknown) {
      settled = true;
      resolve({
        exitCode: null,
        timedOut: false,
        spawnError: error instanceof Error ? error.message : 'spawn failed',
        stdout: '',
        stderr: '',
        truncated: false,
        durationMs: Date.now() - startedAt,
      });
      return;
    }

    function stop(): void {
      stopProcessTree(child, 'SIGTERM');
      killTimer ??= setTimeout(() => stopProcessTree(child, 'SIGKILL'), killGraceMs);
    }
    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      stop();
    }, options.timeoutMs);
    if (options.signal?.aborted === true) stop();
    else options.signal?.addEventListener('abort', stop, { once: true });

    child.stdout?.on('data', (chunk: Buffer) => stdout.push(chunk));
    child.stderr?.on('data', (chunk: Buffer) => stderr.push(chunk));
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(JSON.stringify(options.input));

    child.once('error', (error: Error) => finish(error.message));
    child.once('exit', (code) => {
      exitCode = code;
      // Background processes can hold the pipes open after the shell exits.
      drainTimer = setTimeout(() => {
        stopProcessTree(child, 'SIGKILL');
        child.stdout?.destroy();
        child.stderr?.destroy();
      }, drainAfterExitMs);
    });
    child.once('close', (code) => {
      exitCode ??= code;
      finish();
    });
  });
}
