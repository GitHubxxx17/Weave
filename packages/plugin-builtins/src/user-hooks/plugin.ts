import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import {
  definePlugin,
  pluginApiVersion,
  promptSubmitHook,
  sessionStoreRef,
  toolAroundHook,
  turnContextHook,
  turnEndHook,
  type KernelPlugin,
  type PluginEnv,
  type PluginEventRecord,
  type PromptSubmitOutcome,
  type TurnEndInfo,
} from '@weave/plugin';
import type { SessionEvent } from '@weave/runtime';
import { runHookCommand, type HookRunResult } from './run-command.js';
import {
  hookRunPayloadSchema,
  matchesTool,
  userHookInputVersion,
  type HookRunPayload,
  type UserHook,
  type UserHookEvent,
  type UserHookInput,
  type UserHookSource,
} from './schema.js';

export const userHooksPluginId = 'builtin-user-hooks';
export const hookRunEventType = `${userHooksPluginId}/hook-run`;

/** Longest context a single Hook may hand to the Agent. */
export const maxHookContextBytes = 8 * 1024;
const maxStderrRecordBytes = 1024;
const maxToolResultInput = 16 * 1024;
const pendingContextTtlMs = 30 * 60 * 1000;
const maxPendingPerSession = 20;

export interface UserHooksPluginOptions {
  /** Reads the configured Hooks; consulted on every event, so edits apply at once. */
  readonly source: UserHookSource;
  /** Base environment for Hook commands, before secrets are filtered out. */
  readonly environment: () => NodeJS.ProcessEnv | Promise<NodeJS.ProcessEnv>;
  /** The project folder of a Session; Hooks run in the home directory without one. */
  readonly resolveProjectDir?: ((sessionId: string) => Promise<string | undefined>) | undefined;
}

interface HookVerdict {
  readonly outcome: 'ok' | 'blocked' | 'warned';
  /** Text for the user or the model when the run blocked or failed. */
  readonly reason: string;
}

/** What the plugin remembers about a prompt it let through, until its turn starts. */
interface PendingPrompt {
  readonly digest: string;
  readonly context: readonly string[];
  readonly runs: readonly HookRunPayload[];
  readonly at: number;
}

function truncateUtf8(text: string, maxBytes: number): string {
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.byteLength <= maxBytes) return text;
  let end = maxBytes;
  // Do not cut a multi-byte character in half.
  while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end -= 1;
  return bytes.subarray(0, end).toString('utf8');
}

function digestOf(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

/** The text of a message's text parts, joined with newlines. */
export function userMessageText(message: {
  readonly content: readonly { readonly type: string; readonly text?: string }[];
}): string {
  return message.content
    .flatMap((part) => (part.type === 'text' && part.text !== undefined ? [part.text] : []))
    .join('\n');
}

/** Judges one run: exit 0 allows, exit 2 blocks, anything else follows `onError`. */
export function judgeHookRun(hook: UserHook, result: HookRunResult): HookVerdict {
  const stderr = result.stderr.trim();
  if (result.spawnError === undefined && !result.timedOut && result.exitCode === 0) {
    return { outcome: 'ok', reason: '' };
  }
  if (result.spawnError === undefined && !result.timedOut && result.exitCode === 2) {
    return { outcome: 'blocked', reason: stderr === '' ? '（Hook 没有给出原因）' : stderr };
  }
  const why =
    result.spawnError !== undefined
      ? `无法启动：${result.spawnError}`
      : result.timedOut
        ? `超过 ${hook.timeoutSeconds} 秒未结束，已终止`
        : `退出码 ${result.exitCode ?? '无（被信号终止）'}`;
  const reason = stderr === '' ? why : `${why}：${stderr}`;
  return { outcome: hook.onError === 'block' ? 'blocked' : 'warned', reason };
}

function hookLabel(name: string, text: string): string {
  return `[来自 Hook ${name}]\n${text}`;
}

/** Everything a runner of one event needs, shared by the handlers. */
class UserHooksRuntime {
  readonly pending = new Map<string, PendingPrompt[]>();
  readonly detached = new Set<Promise<void>>();

  constructor(
    readonly options: UserHooksPluginOptions,
    readonly record: (sessionId: string, payload: HookRunPayload) => Promise<void>,
    readonly signal: AbortSignal,
  ) {}

  hooksFor(event: UserHookEvent, toolName?: string): readonly UserHook[] {
    return this.options.source
      .list()
      .filter(
        (hook) =>
          hook.enabled &&
          hook.event === event &&
          (toolName === undefined || matchesTool(hook.matcher, toolName)),
      );
  }

  async run(
    hook: UserHook,
    input: UserHookInput,
  ): Promise<{ result: HookRunResult; verdict: HookVerdict; payload: HookRunPayload }> {
    const projectDir =
      (await this.options.resolveProjectDir?.(input.sessionId).catch(() => undefined)) ?? homedir();
    const result = await runHookCommand({
      command: hook.command,
      cwd: projectDir,
      baseEnvironment: await this.options.environment(),
      event: hook.event,
      sessionId: input.sessionId,
      input: { ...input, projectDir },
      timeoutMs: hook.timeoutSeconds * 1000,
      signal: this.signal,
    });
    const verdict = judgeHookRun(hook, result);
    const stderrText = verdict.outcome === 'ok' ? result.stderr : result.stderr || verdict.reason;
    const payload: HookRunPayload = {
      hookId: hook.id,
      hookName: hook.name,
      event: hook.event,
      exitCode: result.exitCode,
      timedOut: result.timedOut,
      durationMs: result.durationMs,
      blocked: verdict.outcome === 'blocked',
      outcome: verdict.outcome,
      stderr: truncateUtf8(stderrText, maxStderrRecordBytes),
      ...(input.turnId === undefined ? {} : { turnId: input.turnId }),
      ...(input.toolCallId === undefined ? {} : { toolCallId: input.toolCallId }),
      ...(input.toolName === undefined ? {} : { toolName: input.toolName }),
    };
    return { result, verdict, payload };
  }

  /** Runs `work` without delaying the caller; failures never surface. */
  runDetached(work: () => Promise<void>): void {
    const task = work().catch(() => undefined);
    this.detached.add(task);
    void task.finally(() => this.detached.delete(task));
  }

  rememberPrompt(sessionId: string, entry: PendingPrompt): void {
    const now = Date.now();
    const list = (this.pending.get(sessionId) ?? []).filter(
      (item) => now - item.at < pendingContextTtlMs,
    );
    list.push(entry);
    this.pending.set(sessionId, list.slice(-maxPendingPerSession));
  }

  takePrompt(sessionId: string, digest: string): PendingPrompt | undefined {
    const list = this.pending.get(sessionId);
    if (list === undefined) return undefined;
    const index = list.findIndex((item) => item.digest === digest);
    if (index < 0) return undefined;
    const [entry] = list.splice(index, 1);
    if (list.length === 0) this.pending.delete(sessionId);
    return entry;
  }
}

function toolArgumentsOf(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

/** Finds the turn's user message text and whether it is the Session's first turn. */
function turnPrompt(
  events: readonly SessionEvent[],
  turnId: string,
): { readonly text: string | undefined; readonly firstTurn: boolean } {
  let started: Extract<SessionEvent, { type: 'turn.started' }> | undefined;
  let turns = 0;
  for (const event of events) {
    if (event.type !== 'turn.started') continue;
    turns += 1;
    if (event.payload.turnId === turnId) started = event;
  }
  if (started === undefined) return { text: undefined, firstTurn: false };
  const messageId = started.payload.userMessageId;
  for (const event of events) {
    if (event.type === 'message.created' && event.payload.messageId === messageId) {
      return {
        text: userMessageText(event.payload.message as Parameters<typeof userMessageText>[0]),
        firstTurn: turns === 1,
      };
    }
  }
  return { text: undefined, firstTurn: turns === 1 };
}

/**
 * The builtin plugin behind user-configured Hooks. It contributes no tools:
 * every event reaches it through the kernel's ordinary hook points
 * (`weave.prompt.submit`, `weave.turn.context`, `weave.tools.around`,
 * `weave.turn.end`), so the Runner has no special case for it. Hooks run in
 * every permission mode, because they sit around the shared Tool Pipeline.
 */
export function createUserHooksPlugin(options: UserHooksPluginOptions): KernelPlugin {
  return definePlugin({
    manifest: {
      id: userHooksPluginId,
      name: 'User Hooks',
      version: '1.0.0',
      apiVersion: pluginApiVersion,
      capabilities: ['event'],
      contributes: {
        events: [hookRunEventType],
        hooks: [promptSubmitHook.id, turnContextHook.id, toolAroundHook.id, turnEndHook.id],
      },
    },
    setup(env: PluginEnv) {
      const hookRun = env.defineEvent('hook-run', {
        schema: hookRunPayloadSchema,
        project: {
          initial: (): readonly HookRunPayload[] => [],
          apply: (state: readonly HookRunPayload[], event: PluginEventRecord<HookRunPayload>) =>
            [...state, event.payload].slice(-500),
        },
      });
      const store = env.use(sessionStoreRef);
      const record = async (sessionId: string, payload: HookRunPayload): Promise<void> => {
        try {
          await (await store.get()).append(sessionId, [hookRun.create(payload)]);
        } catch {
          // A failed record never changes what the Hook decided.
        }
      };
      const runtime = new UserHooksRuntime(options, record, env.signal);

      env.onHook(promptSubmitHook, async (info, next): Promise<PromptSubmitOutcome> => {
        const context: string[] = [];
        const runs: HookRunPayload[] = [];
        for (const hook of runtime.hooksFor('userPromptSubmit')) {
          const { result, verdict, payload } = await runtime.run(hook, {
            schemaVersion: userHookInputVersion,
            event: 'userPromptSubmit',
            sessionId: info.sessionId,
            projectDir: '',
            prompt: info.text,
          });
          if (verdict.outcome === 'blocked') {
            // A Session with no events has no log to write to yet.
            const existing = await (
              await store.get()
            )
              .read(info.sessionId)
              .then((events) => events.length > 0)
              .catch(() => false);
            if (existing) await record(info.sessionId, payload);
            return {
              action: 'block',
              reason: `Hook ${hook.name} 拒绝了这条消息：${verdict.reason}`,
            };
          }
          const output = result.stdout.trim();
          const text = truncateUtf8(output, maxHookContextBytes);
          if (verdict.outcome === 'ok' && text !== '') {
            context.push(hookLabel(hook.name, text));
            runs.push({ ...payload, contextBytes: Buffer.byteLength(text, 'utf8') });
          } else {
            runs.push(payload);
          }
        }
        const downstream = await next(info);
        if (downstream.action === 'block') return downstream;
        if (runs.length > 0) {
          runtime.rememberPrompt(info.sessionId, {
            digest: digestOf(info.text),
            context,
            runs,
            at: Date.now(),
          });
        }
        return { action: 'allow', context: [...context, ...downstream.context] };
      });

      env.onHook(turnContextHook, async (info, next) => {
        const added = [...(await next(info))];
        let events: readonly SessionEvent[];
        try {
          events = await (await store.get()).read(info.sessionId);
        } catch {
          return added;
        }
        const { text, firstTurn } = turnPrompt(events, info.turnId);
        if (firstTurn) {
          for (const hook of runtime.hooksFor('agentSpawn')) {
            const { payload } = await runtime.run(hook, {
              schemaVersion: userHookInputVersion,
              event: 'agentSpawn',
              sessionId: info.sessionId,
              projectDir: '',
              turnId: info.turnId,
            });
            await record(info.sessionId, payload);
          }
        }
        const pending =
          text === undefined ? undefined : runtime.takePrompt(info.sessionId, digestOf(text));
        if (pending !== undefined) {
          for (const payload of pending.runs) {
            await record(info.sessionId, { ...payload, turnId: info.turnId });
          }
          added.push(...pending.context);
        }
        return added;
      });

      env.onHook(toolAroundHook, async (request, next) => {
        const { sessionId } = request;
        if (sessionId === undefined) return next(request);
        const toolArguments = toolArgumentsOf(request.arguments);
        const base = {
          schemaVersion: userHookInputVersion,
          sessionId,
          projectDir: '',
          ...(request.turnId === undefined ? {} : { turnId: request.turnId }),
          toolName: request.name,
          toolCallId: request.toolCallId,
          toolArguments,
        } as const;
        for (const hook of runtime.hooksFor('preToolUse', request.name)) {
          const { verdict, payload } = await runtime.run(hook, { ...base, event: 'preToolUse' });
          await record(sessionId, payload);
          if (verdict.outcome === 'blocked') {
            return {
              toolCallId: request.toolCallId,
              name: request.name,
              content: `[Hook ${hook.name} 阻止了这次调用]\n${verdict.reason}`,
              truncated: false,
            };
          }
        }
        const result = await next(request);
        const post = runtime.hooksFor('postToolUse', request.name);
        if (post.length > 0) {
          runtime.runDetached(async () => {
            for (const hook of post) {
              const { payload } = await runtime.run(hook, {
                ...base,
                event: 'postToolUse',
                toolResult: {
                  content: truncateUtf8(result.content, maxToolResultInput),
                  truncated: result.truncated,
                },
              });
              await record(sessionId, payload);
            }
          });
        }
        return result;
      });

      env.onHook(turnEndHook, (info: TurnEndInfo) => {
        const stop = runtime.hooksFor('stop');
        if (stop.length === 0) return;
        runtime.runDetached(async () => {
          for (const hook of stop) {
            const { payload } = await runtime.run(hook, {
              schemaVersion: userHookInputVersion,
              event: 'stop',
              sessionId: info.sessionId,
              projectDir: '',
              turnId: info.turnId,
              status: info.status,
              ...(info.reason === undefined ? {} : { reason: info.reason }),
            });
            await record(info.sessionId, payload);
          }
        });
      });
    },
  });
}
