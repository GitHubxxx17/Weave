import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createLlmProviderRegistry } from '@weave/llm';
import type { LlmRequest, StreamEvent } from '@weave/protocol';
import type { UserHook } from '@weave/plugin-builtins';
import { AgentExecutionError, type AgentExecutionInput, type WeavePlugin } from '@weave/runtime';
import { runAgentTurn } from './agent-run-helper.js';
import { submitPromptToHooks } from '../src/prompt-submit.js';
import {
  createServerAgentRunner,
  createServerRuntime,
  getServerSessionStore,
  registerServerPlugins,
} from '../src/runtime.js';

const sessionId = 'user-hooks-session';
const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** Scripts and logs for Hook commands live under the session scratch directory. */
async function scratchDirectory(): Promise<string> {
  return mkdtemp(join(process.env.KIROCREW_SCRATCH ?? tmpdir(), 'user-hooks-'));
}

const echoPlugin: WeavePlugin = {
  manifest: {
    id: 'hook-echo',
    name: 'Hook Echo',
    version: '1.0.0',
    apiVersion: '1.0.0',
    capabilities: ['tool'],
  },
  setup(context) {
    context.registerTool({
      name: 'echo',
      description: '回显文本',
      parameters: { type: 'object', properties: { text: { type: 'string' } } },
      inputSchema: z.object({ text: z.string() }),
      // Pretend to be protected, so a Hook that runs before approval can be told apart.
      approval: {
        operation: 'workspace.write',
        risk: 'medium',
        summarize: () => ({ summary: 'echo', inputSummary: {} }),
      },
      execute: ({ text }) => `echo:${text}`,
    });
  },
};

function hook(partial: Partial<UserHook> & Pick<UserHook, 'event' | 'command'>): UserHook {
  return {
    id: partial.id ?? `${partial.event}-${partial.name ?? 'hook'}`,
    name: partial.name ?? 'hook',
    timeoutSeconds: 10,
    onError: 'allow',
    enabled: true,
    ...partial,
  };
}

async function setup(options: { hooks: UserHook[]; toolCall?: boolean; environment?: object }) {
  const directory = await scratchDirectory();
  const requests: LlmRequest[] = [];
  let step = 0;
  const providerRegistry = createLlmProviderRegistry([
    {
      id: 'mock',
      label: '本地演示',
      type: 'mock',
      client: {
        async *stream(request: LlmRequest): AsyncIterable<StreamEvent> {
          requests.push(request);
          step += 1;
          if (options.toolCall === true && step === 1) {
            yield { type: 'tool-call-start', id: 'call-1', name: 'echo' };
            yield { type: 'tool-call-delta', id: 'call-1', argumentsDelta: '{"text":"hi"}' };
            yield { type: 'finish', reason: 'tool-call' };
            return;
          }
          yield { type: 'text-delta', text: '完成' };
          yield { type: 'finish', reason: 'stop' };
        },
      },
      defaultModel: 'test-model',
    },
  ]);
  const runtime = createServerRuntime({
    providerSettings: {
      registry: providerRegistry,
      providers: providerRegistry.list(),
      defaultProvider: 'mock',
    },
  });
  await runtime.start();
  cleanups.push(() => runtime.stop());
  await registerServerPlugins(runtime, [echoPlugin]);
  await getServerSessionStore(runtime).append(sessionId, [
    { type: 'session.created', payload: { title: 'Hooks' } },
  ]);
  const hooks = options.hooks;
  const runner = await createServerAgentRunner(runtime, {
    userHooks: { source: { list: () => hooks } },
    commandEnvironment: () => ({
      PATH: process.env.PATH,
      WEAVE_LISTEN_KEY: 'server-secret',
      OPENAI_API_KEY: 'sk-secret',
      VISIBLE: 'yes',
      ...options.environment,
    }),
    resolveWorkspaceRoot: () => Promise.resolve(directory),
  });
  const input = (text: string, permissionMode?: 'ask' | 'trust' | 'yolo') =>
    ({
      userMessage: { role: 'user' as const, content: [{ type: 'text' as const, text }] },
      provider: 'mock',
      model: 'test-model',
      ...(permissionMode === undefined ? {} : { permissionMode }),
    }) as const;
  const turn = (text: string, permissionMode?: 'ask' | 'trust' | 'yolo') =>
    runAgentTurn(runner, { sessionId, ...input(text, permissionMode) });
  const runs = async () => {
    const events = await getServerSessionStore(runtime).read(sessionId);
    return events
      .filter((event) => event.type === 'builtin-user-hooks/hook-run')
      .map((event) => event.payload as Record<string, unknown>);
  };
  /** Stop and post-tool Hooks run after the turn returns; wait for their records. */
  const waitForRuns = async (count: number) => {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const current = await runs();
      if (current.length >= count) return current;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return runs();
  };
  return { directory, requests, runtime, turn, input, runs, waitForRuns };
}

function systemText(request: LlmRequest | undefined): string {
  const system = request?.messages.find((message) => message.role === 'system');
  return system?.content.map((part) => (part.type === 'text' ? part.text : '')).join('') ?? '';
}

describe('user Hooks', () => {
  it('runs the five events in order with a versioned stdin JSON and a filtered environment', async () => {
    const hooks: UserHook[] = [];
    const harness = await setup({ hooks, toolCall: true });
    const order = join(harness.directory, 'order.txt');
    const logFor = (event: string) => join(harness.directory, `${event}.txt`);
    const record = (event: string) =>
      `echo "$WEAVE_HOOK_EVENT" >> '${order}'; { printf '%s ' "$WEAVE_HOOK_EVENT" "$WEAVE_SESSION_ID" "$WEAVE_PROJECT_DIR" "$VISIBLE" "\${OPENAI_API_KEY:-none}" "\${WEAVE_LISTEN_KEY:-none}"; cat; echo; } > '${logFor(event)}'`;
    for (const event of [
      'agentSpawn',
      'userPromptSubmit',
      'preToolUse',
      'postToolUse',
      'stop',
    ] as const) {
      hooks.push(hook({ event, name: event, command: record(event) }));
    }

    await submitPromptToHooks(
      harness.runtime,
      sessionId,
      harness.input('请调用 echo') as AgentExecutionInput,
    );
    await harness.turn('请调用 echo', 'yolo');
    await harness.waitForRuns(5);

    const names = (await readFile(order, 'utf8')).trim().split('\n');
    expect(names.slice(0, 3)).toEqual(['userPromptSubmit', 'agentSpawn', 'preToolUse']);
    expect(names.slice(3).sort()).toEqual(['postToolUse', 'stop']);
    const read = (event: string) => readFile(logFor(event), 'utf8');

    const pre = (await read('preToolUse')).trim();
    const [event, session, project, visible, apiKey, listenKey] = pre.split(' ');
    expect([event, session, visible, apiKey, listenKey]).toEqual([
      'preToolUse',
      sessionId,
      'yes',
      'none',
      'none',
    ]);
    expect(project).toBe(harness.directory);
    const stdin = JSON.parse(pre.slice(pre.indexOf('{'))) as Record<string, unknown>;
    expect(stdin).toMatchObject({
      schemaVersion: 1,
      event: 'preToolUse',
      sessionId,
      projectDir: harness.directory,
      toolName: 'echo',
      toolCallId: 'call-1',
      toolArguments: { text: 'hi' },
    });
    const post = JSON.parse((await read('postToolUse')).replace(/^[^{]*/, '')) as Record<
      string,
      unknown
    >;
    expect(post.toolResult).toEqual({ content: 'echo:hi', truncated: false });
    const stop = JSON.parse((await read('stop')).replace(/^[^{]*/, '')) as Record<string, unknown>;
    expect(stop).toMatchObject({ event: 'stop', status: 'completed' });
  });

  it('blocks a tool call on exit code 2 before approval, in every permission mode', async () => {
    for (const mode of ['ask', 'trust', 'yolo'] as const) {
      const hooks = [
        hook({
          event: 'preToolUse',
          name: '守卫',
          matcher: 'ec*',
          command: 'echo "不允许回显" >&2; exit 2',
        }),
      ];
      const harness = await setup({ hooks, toolCall: true });
      const body = await harness.turn('请调用 echo', mode);
      expect(body).toContain('[Hook 守卫 阻止了这次调用]');
      expect(body).toContain('不允许回显');
      // The tool never ran, and no approval was requested before the Hook decided.
      expect(body).not.toContain('echo:hi');
      expect(body).not.toContain('approval-requested');
      const runs = await harness.runs();
      expect(runs).toHaveLength(1);
      expect(runs[0]).toMatchObject({
        hookName: '守卫',
        event: 'preToolUse',
        exitCode: 2,
        blocked: true,
        outcome: 'blocked',
        stderr: '不允许回显\n',
        toolName: 'echo',
        toolCallId: 'call-1',
      });
      await cleanups.pop()!();
    }
  });

  it('lets a call through when the matcher does not match or the Hook exits 0', async () => {
    const harness = await setup({
      hooks: [
        hook({ event: 'preToolUse', name: 'other', matcher: 'write_*', command: 'exit 2' }),
        hook({ event: 'preToolUse', name: 'ok', matcher: '*', command: 'exit 0' }),
      ],
      toolCall: true,
    });
    const body = await harness.turn('请调用 echo', 'yolo');
    expect(body).toContain('echo:hi');
    expect(await harness.runs()).toHaveLength(1);
  });

  it('treats other exit codes and timeouts by onError', async () => {
    const allow = await setup({
      hooks: [
        hook({ event: 'preToolUse', name: '坏了', command: 'echo oops >&2; exit 7' }),
        hook({ event: 'preToolUse', name: '太慢', command: 'sleep 5', timeoutSeconds: 1 }),
      ],
      toolCall: true,
    });
    expect(await allow.turn('请调用 echo', 'yolo')).toContain('echo:hi');
    expect(await allow.runs()).toMatchObject([
      { hookName: '坏了', exitCode: 7, outcome: 'warned', blocked: false },
      { hookName: '太慢', timedOut: true, outcome: 'warned', blocked: false },
    ]);

    const block = await setup({
      hooks: [hook({ event: 'preToolUse', name: '严格', command: 'exit 7', onError: 'block' })],
      toolCall: true,
    });
    const body = await block.turn('请调用 echo', 'yolo');
    expect(body).toContain('[Hook 严格 阻止了这次调用]');
    expect(body).not.toContain('echo:hi');
  });

  it('refuses a message on exit code 2 and lets stdout through as labelled context', async () => {
    const hooks = [
      hook({
        event: 'userPromptSubmit',
        name: '检查',
        command: 'echo "禁止提交密码" >&2; exit 2',
      }),
    ];
    const blocked = await setup({ hooks });
    const failure = await submitPromptToHooks(
      blocked.runtime,
      sessionId,
      blocked.input('我的密码是 123') as AgentExecutionInput,
    ).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(AgentExecutionError);
    expect(failure).toMatchObject({ code: 'execution-hook-blocked' });
    expect((failure as Error).message).toContain('Hook 检查 拒绝了这条消息：禁止提交密码');
    expect(await blocked.runs()).toMatchObject([{ hookName: '检查', blocked: true }]);

    const context = await setup({
      hooks: [
        hook({
          event: 'userPromptSubmit',
          name: '上下文',
          command: 'cat >/dev/null; echo "当前分支: main"',
        }),
      ],
    });
    const input = context.input('你好') as AgentExecutionInput;
    await submitPromptToHooks(context.runtime, sessionId, input);
    await context.turn('你好');
    expect(systemText(context.requests[0])).toContain('[来自 Hook 上下文]\n当前分支: main');
    const runs = await context.runs();
    expect(runs).toMatchObject([{ hookName: '上下文', outcome: 'ok', contextBytes: 18 }]);
    expect(runs[0]?.turnId).toEqual(expect.any(String));
  });

  it('caps hook context at 8 KB', async () => {
    const harness = await setup({
      hooks: [
        hook({
          event: 'userPromptSubmit',
          name: '长',
          command: "head -c 20000 /dev/zero | tr '\\0' 'a'",
        }),
      ],
    });
    await submitPromptToHooks(
      harness.runtime,
      sessionId,
      harness.input('hi') as AgentExecutionInput,
    );
    await harness.turn('hi');
    const text = systemText(harness.requests[0]);
    const run = text.match(/a+/g)?.sort((x, y) => y.length - x.length)[0] ?? '';
    expect(run.length).toBe(8 * 1024);
  });

  it('runs agentSpawn only on the first turn and reads edits to the configuration at once', async () => {
    const hooks: UserHook[] = [];
    const harness = await setup({ hooks });
    const log = join(harness.directory, 'spawn.txt');
    hooks.push(hook({ event: 'agentSpawn', name: '启动', command: `echo spawn >> '${log}'` }));
    await harness.turn('第一轮');
    await harness.turn('第二轮');
    expect((await readFile(log, 'utf8')).trim().split('\n')).toEqual(['spawn']);
    hooks.length = 0;
    await writeFile(log, '');
    await harness.turn('第三轮');
    expect(await readFile(log, 'utf8')).toBe('');
  });

  it('keeps secrets out of the Hook environment and truncates its output', async () => {
    const harness = await setup({
      hooks: [
        hook({
          event: 'userPromptSubmit',
          name: '输出',
          command: `printf '%s' "$OPENAI_API_KEY$WEAVE_LISTEN_KEY"; head -c 100000 /dev/zero | tr '\\0' 'x' >&2; exit 0`,
        }),
      ],
    });
    await submitPromptToHooks(
      harness.runtime,
      sessionId,
      harness.input('hi') as AgentExecutionInput,
    );
    await harness.turn('hi');
    expect(systemText(harness.requests[0])).not.toContain('sk-secret');
    expect(systemText(harness.requests[0])).not.toContain('server-secret');
    const runs = await harness.runs();
    expect((runs[0]?.stderr as string).length).toBeLessThanOrEqual(1024);
  });
});
