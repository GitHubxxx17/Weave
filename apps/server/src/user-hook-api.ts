import { homedir } from 'node:os';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import {
  judgeHookRun,
  runHookCommand,
  userHookInputVersion,
  type UserHook,
  type UserHookEvent,
  type UserHookInput,
} from '@weave/plugin-builtins';
import { isLoopbackAddress } from './storage-api.js';
import { userHookInputSchema, UserHookLimitError, type UserHookStore } from './user-hook-store.js';
import { getConnInfo } from '@hono/node-server/conninfo';

/** Dependencies of the user Hook configuration routes. */
export interface UserHookAppOptions {
  readonly userHookStore?: UserHookStore | undefined;
  /** Test seam: resolves the peer address of a request. Defaults to the Node connection info. */
  readonly userHookRemoteAddress?: ((context: Context) => string | undefined) | undefined;
  /** Base environment for a trial run; secrets are filtered like `run_command` does. */
  readonly userHookEnvironment?: (() => NodeJS.ProcessEnv | Promise<NodeJS.ProcessEnv>) | undefined;
  /** Working directory of a trial run; defaults to the user's home directory. */
  readonly userHookTestDirectory?: string | undefined;
}

function nodeRemoteAddress(context: Context): string | undefined {
  try {
    return getConnInfo(context).remote.address;
  } catch {
    return undefined;
  }
}

function failure(
  context: Context,
  status: 400 | 403 | 404 | 409 | 503,
  code: string,
  message: string,
): Response {
  context.header('Cache-Control', 'no-store');
  return context.json({ error: { code, message } }, status);
}

/** The JSON a trial run feeds the Hook: realistic values for its event. */
export function sampleHookInput(event: UserHookEvent, projectDir: string): UserHookInput {
  const base = {
    schemaVersion: userHookInputVersion,
    event,
    sessionId: 'hook-test-session',
    projectDir,
  } as const;
  switch (event) {
    case 'agentSpawn':
      return { ...base, turnId: 'hook-test-turn' };
    case 'userPromptSubmit':
      return { ...base, prompt: '请帮我看一下这个项目的结构' };
    case 'preToolUse':
      return {
        ...base,
        turnId: 'hook-test-turn',
        toolName: 'write_file',
        toolCallId: 'hook-test-call',
        toolArguments: { path: 'src/index.ts', content: '// 示例内容' },
      };
    case 'postToolUse':
      return {
        ...base,
        turnId: 'hook-test-turn',
        toolName: 'write_file',
        toolCallId: 'hook-test-call',
        toolArguments: { path: 'src/index.ts', content: '// 示例内容' },
        toolResult: { content: '已写入 src/index.ts', truncated: false },
      };
    case 'stop':
      return { ...base, turnId: 'hook-test-turn', status: 'completed' };
  }
}

const emptyBodySchema = z.object({}).strict();

/**
 * Mounts `/settings/hooks`: list, create, replace, delete and trial-run user
 * Hooks. Hooks run commands with the user's permissions, so every write and
 * the trial run accept loopback peers only (`user-hook-local-only`), even
 * when the Server listens on the LAN and the caller holds the access token.
 */
export function registerUserHookRoutes(app: Hono, options: UserHookAppOptions): void {
  const remoteAddress = options.userHookRemoteAddress ?? nodeRemoteAddress;

  function store(context: Context): UserHookStore | Response {
    return (
      options.userHookStore ?? failure(context, 503, 'user-hook-unavailable', '钩子配置不可用')
    );
  }

  function localOnly(context: Context): Response | undefined {
    return isLoopbackAddress(remoteAddress(context))
      ? undefined
      : failure(
          context,
          403,
          'user-hook-local-only',
          '钩子只能在运行 Weave 的这台电脑上修改和试运行',
        );
  }

  async function readBody(context: Context): Promise<unknown> {
    try {
      return await context.req.json();
    } catch {
      return undefined;
    }
  }

  app.get('/settings/hooks', (context) => {
    context.header('Cache-Control', 'no-store');
    const hooks = store(context);
    if (hooks instanceof Response) return hooks;
    return context.json({ hooks: hooks.list() });
  });

  app.post('/settings/hooks', async (context) => {
    const denied = localOnly(context);
    if (denied !== undefined) return denied;
    const hooks = store(context);
    if (hooks instanceof Response) return hooks;
    const parsed = userHookInputSchema.safeParse(await readBody(context));
    if (!parsed.success) return failure(context, 400, 'user-hook-invalid', '钩子配置无效');
    try {
      context.header('Cache-Control', 'no-store');
      return context.json(hooks.create(parsed.data), 201);
    } catch (error: unknown) {
      if (error instanceof UserHookLimitError)
        return failure(context, 409, 'user-hook-limit', error.message);
      return failure(context, 503, 'user-hook-unavailable', '钩子配置不可用');
    }
  });

  app.put('/settings/hooks/:id', async (context) => {
    const denied = localOnly(context);
    if (denied !== undefined) return denied;
    const hooks = store(context);
    if (hooks instanceof Response) return hooks;
    const parsed = userHookInputSchema.safeParse(await readBody(context));
    if (!parsed.success) return failure(context, 400, 'user-hook-invalid', '钩子配置无效');
    context.header('Cache-Control', 'no-store');
    const updated = hooks.update(context.req.param('id'), parsed.data);
    return updated === undefined
      ? failure(context, 404, 'user-hook-not-found', '没有找到这个钩子')
      : context.json(updated);
  });

  app.delete('/settings/hooks/:id', (context) => {
    const denied = localOnly(context);
    if (denied !== undefined) return denied;
    const hooks = store(context);
    if (hooks instanceof Response) return hooks;
    context.header('Cache-Control', 'no-store');
    return hooks.remove(context.req.param('id'))
      ? context.json({ deleted: true })
      : failure(context, 404, 'user-hook-not-found', '没有找到这个钩子');
  });

  app.post('/settings/hooks/:id/test', async (context) => {
    const denied = localOnly(context);
    if (denied !== undefined) return denied;
    const hooks = store(context);
    if (hooks instanceof Response) return hooks;
    const body = await context.req.text();
    if (body.trim() !== '' && !emptyBodySchema.safeParse(await readBodyText(body)).success)
      return failure(context, 400, 'user-hook-invalid', '试运行不接受参数');
    const hook: UserHook | undefined = hooks.get(context.req.param('id'));
    if (hook === undefined) return failure(context, 404, 'user-hook-not-found', '没有找到这个钩子');
    const projectDir = options.userHookTestDirectory ?? homedir();
    const input = sampleHookInput(hook.event, projectDir);
    const result = await runHookCommand({
      command: hook.command,
      cwd: projectDir,
      baseEnvironment: await (options.userHookEnvironment?.() ?? process.env),
      event: hook.event,
      sessionId: input.sessionId,
      input,
      timeoutMs: hook.timeoutSeconds * 1000,
    });
    const verdict = judgeHookRun(hook, result);
    context.header('Cache-Control', 'no-store');
    return context.json({
      input,
      exitCode: result.exitCode,
      timedOut: result.timedOut,
      durationMs: result.durationMs,
      stdout: result.stdout,
      stderr: result.stderr,
      truncated: result.truncated,
      ...(result.spawnError === undefined ? {} : { spawnError: result.spawnError }),
      outcome: verdict.outcome,
      reason: verdict.reason,
    });
  });
}

function readBodyText(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}
