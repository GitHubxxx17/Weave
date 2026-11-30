import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  judgeHookRun,
  matchesTool,
  maxHookOutputBytes,
  runHookCommand,
  userHookSchema,
  type HookRunResult,
  type UserHook,
  type UserHookInput,
} from '../src/index.js';

const input: UserHookInput = {
  schemaVersion: 1,
  event: 'preToolUse',
  sessionId: 's1',
  projectDir: '',
  toolName: 'echo',
};

async function scratch(): Promise<string> {
  return mkdtemp(join(process.env.KIROCREW_SCRATCH ?? tmpdir(), 'hook-unit-'));
}

function run(command: string, extra: { timeoutMs?: number; cwd?: string } = {}) {
  return runHookCommand({
    command,
    cwd: extra.cwd ?? tmpdir(),
    baseEnvironment: { PATH: process.env.PATH, API_TOKEN: 'secret', WEAVE_KEY: 'x', KEEP: 'yes' },
    event: 'preToolUse',
    sessionId: 's1',
    input,
    timeoutMs: extra.timeoutMs ?? 10_000,
  });
}

const baseHook = userHookSchema.parse({
  id: 'h',
  name: 'h',
  event: 'preToolUse',
  command: 'true',
});
const finished = (partial: Partial<HookRunResult>): HookRunResult => ({
  exitCode: 0,
  timedOut: false,
  stdout: '',
  stderr: '',
  truncated: false,
  durationMs: 1,
  ...partial,
});

describe('matchesTool', () => {
  it('matches everything without a matcher and treats * as a wildcard', () => {
    expect(matchesTool(undefined, 'anything')).toBe(true);
    expect(matchesTool('*', 'anything')).toBe(true);
    expect(matchesTool('git_*', 'git_commit')).toBe(true);
    expect(matchesTool('git_*', 'xgit_commit')).toBe(false);
    expect(matchesTool('*_file', 'write_file')).toBe(true);
    expect(matchesTool('read_file', 'read_file')).toBe(true);
    expect(matchesTool('read_file', 'read_file2')).toBe(false);
    expect(matchesTool('a.b', 'axb')).toBe(false);
  });
});

describe('userHookSchema', () => {
  it('defaults the timeout to 10 seconds and onError to allow, and bounds the timeout', () => {
    expect(baseHook).toMatchObject({ timeoutSeconds: 10, onError: 'allow', enabled: true });
    expect(userHookSchema.safeParse({ ...baseHook, timeoutSeconds: 0 }).success).toBe(false);
    expect(userHookSchema.safeParse({ ...baseHook, timeoutSeconds: 61 }).success).toBe(false);
    expect(userHookSchema.safeParse({ ...baseHook, timeoutSeconds: 60 }).success).toBe(true);
    expect(userHookSchema.safeParse({ ...baseHook, event: 'unknown' }).success).toBe(false);
  });
});

describe('judgeHookRun', () => {
  const judge = (result: Partial<HookRunResult>, hook: Partial<UserHook> = {}) =>
    judgeHookRun({ ...baseHook, ...hook }, finished(result));

  it('allows exit 0, blocks exit 2 with stderr, and applies onError to the rest', () => {
    expect(judge({}).outcome).toBe('ok');
    expect(judge({ exitCode: 2, stderr: '不行\n' })).toEqual({
      outcome: 'blocked',
      reason: '不行',
    });
    expect(judge({ exitCode: 2 }).reason).toContain('没有给出原因');
    expect(judge({ exitCode: 1 }).outcome).toBe('warned');
    expect(judge({ exitCode: 1 }, { onError: 'block' }).outcome).toBe('blocked');
    expect(judge({ exitCode: null, timedOut: true }).outcome).toBe('warned');
    expect(judge({ exitCode: null, timedOut: true }, { onError: 'block' }).reason).toContain(
      '10 秒',
    );
    expect(judge({ exitCode: null, spawnError: 'ENOENT' }, { onError: 'block' }).outcome).toBe(
      'blocked',
    );
  });
});

describe('runHookCommand', () => {
  it('passes the input JSON on stdin and the event variables, without secrets', async () => {
    const result = await run(
      'cat; echo; echo "$WEAVE_HOOK_EVENT $WEAVE_SESSION_ID $WEAVE_PROJECT_DIR $KEEP ${API_TOKEN:-none} ${WEAVE_KEY:-none}"',
    );
    const [json, vars] = result.stdout.trim().split('\n');
    expect(JSON.parse(json!)).toEqual(input);
    expect(vars).toBe(`preToolUse s1 ${tmpdir()} yes none none`);
    expect(result).toMatchObject({ exitCode: 0, timedOut: false });
  });

  it('runs in the given directory and reports exit code and stderr', async () => {
    const directory = await scratch();
    const result = await run('pwd; echo bad >&2; exit 2', { cwd: directory });
    expect(result.stdout.trim()).toBe(
      await import('node:fs/promises').then((fs) => fs.realpath(directory)),
    );
    expect(result).toMatchObject({ exitCode: 2, stderr: 'bad\n' });
  });

  it('keeps at most 64 KB of each output stream', async () => {
    const result = await run(
      "head -c 200000 /dev/zero | tr '\\0' 'o'; head -c 200000 /dev/zero | tr '\\0' 'e' >&2",
    );
    expect(result.stdout).toHaveLength(maxHookOutputBytes);
    expect(result.stderr).toHaveLength(maxHookOutputBytes);
    expect(result.truncated).toBe(true);
  });

  it('stops the whole process group on timeout', async () => {
    const directory = await scratch();
    const marker = join(directory, 'survivor');
    const started = Date.now();
    const result = await run(`(sleep 3; echo alive > '${marker}') & sleep 30`, { timeoutMs: 300 });
    expect(result.timedOut).toBe(true);
    expect(Date.now() - started).toBeLessThan(5000);
    await new Promise((resolve) => setTimeout(resolve, 3500));
    await expect(readFile(marker, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  }, 15_000);

  it('reports a start failure instead of throwing', async () => {
    const result = await run('true', { cwd: join(tmpdir(), 'does-not-exist-hook-dir') });
    expect(result.spawnError).toBeDefined();
    expect(result.exitCode).toBeNull();
  });
});
