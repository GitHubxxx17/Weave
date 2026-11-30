import { getConnInfo } from '@hono/node-server/conninfo';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { taskIdentifierSchema, taskIdSchema } from '@weave/protocol';
import type { ProjectStore } from '@weave/workspace';
import { ExecutionHttpError, readExecutionJson } from './agent-execution-guard.js';
import { resolveAgentTaskRoot } from './agent-task-api.js';
import type { SessionService } from './session-service.js';
import { isLoopbackAddress } from './storage-api.js';
import { TaskChangesError, type TaskChangesService } from './task-changes.js';

export interface TaskChangesAppOptions {
  readonly taskChangesService?: TaskChangesService | undefined;
  readonly sessionService?: SessionService | undefined;
  readonly projectStore?: ProjectStore | undefined;
  /** Test seam: resolves the peer address of a request. Defaults to the Node connection info. */
  readonly taskChangesRemoteAddress?: ((context: Context) => string | undefined) | undefined;
}

const base = '/sessions/:sessionId/tasks/:taskId';
const emptyBodySchema = z.strictObject({});
const diffQuerySchema = z.strictObject({ path: z.string().min(1).max(4096).optional() });

function nodeRemoteAddress(context: Context): string | undefined {
  try {
    return getConnInfo(context).remote.address;
  } catch {
    return undefined;
  }
}

class UnavailableError extends Error {}

type Status = 400 | 403 | 404 | 409 | 413 | 415 | 422 | 500 | 503;

function reply(
  context: Context,
  status: Status,
  code: string,
  message: string,
  extra: Record<string, unknown> = {},
): Response {
  return context.json({ error: { code, message, ...extra } }, status);
}

function errorResponse(context: Context, error: unknown): Response {
  if (error instanceof TaskChangesError) {
    switch (error.code) {
      case 'task-changes-not-found':
        return reply(context, 404, error.code, error.message);
      case 'task-changes-not-settled':
        return reply(context, 409, error.code, error.message);
      case 'task-changes-conflict':
        return reply(context, 409, error.code, error.message, { conflicts: error.conflicts });
      case 'task-changes-unsupported':
        return reply(context, 422, error.code, error.message);
      case 'task-changes-failed':
        return reply(context, 500, error.code, error.message);
    }
  }
  if (error instanceof UnavailableError)
    return reply(context, 503, 'task-changes-unavailable', 'Task changes are unavailable');
  if (error instanceof ExecutionHttpError)
    return reply(context, error.status, error.code, error.message);
  return reply(context, 500, 'server-internal-error', 'Server request failed');
}

/**
 * Mounts the Studio routes for the changes of worktree child tasks.
 *
 * Reading is open to any admitted peer. Applying and discarding are the user's
 * own action (no Agent Approval) and write to the Project folder, so they are
 * limited to loopback peers even when the Server listens on the LAN. The
 * `/sessions/:sessionId/tasks/*` guards and the global local request guard run
 * first and reject forged Host/Origin and non-JSON bodies.
 */
export function registerTaskChangesRoutes(app: Hono, options: TaskChangesAppOptions): void {
  const remoteAddress = options.taskChangesRemoteAddress ?? nodeRemoteAddress;

  async function scope(context: Context) {
    const session = taskIdentifierSchema.safeParse(context.req.param('sessionId'));
    const task = taskIdSchema.safeParse(context.req.param('taskId'));
    if (!session.success || !task.success)
      throw new TaskChangesError('task-changes-not-found', '找不到这个子任务');
    const { sessionService, projectStore, taskChangesService } = options;
    if (
      sessionService === undefined ||
      projectStore === undefined ||
      taskChangesService === undefined
    )
      throw new UnavailableError();
    let root: string;
    try {
      root = await resolveAgentTaskRoot(
        await sessionService.get(session.data),
        sessionService,
        projectStore,
      );
    } catch {
      throw new TaskChangesError('task-changes-not-found', '找不到这个子任务');
    }
    return { root, taskId: task.data, service: taskChangesService };
  }

  function requireLocal(context: Context): Response | undefined {
    context.header('Cache-Control', 'no-store');
    if (!isLoopbackAddress(remoteAddress(context)))
      return reply(
        context,
        403,
        'task-changes-local-only',
        '应用或丢弃子任务改动只能在运行 Weave 的这台电脑上进行',
      );
    return undefined;
  }

  async function emptyBody(context: Context): Promise<void> {
    if (!emptyBodySchema.safeParse(await readExecutionJson(context.req.raw, 1024)).success)
      throw new ExecutionHttpError(400, 'invalid-request', 'The request body must be {}');
  }

  app.get(`${base}/changes`, async (context) => {
    context.header('Cache-Control', 'no-store');
    try {
      const query = diffQuerySchema.safeParse(
        Object.fromEntries(new URL(context.req.url).searchParams),
      );
      if (!query.success) return reply(context, 400, 'invalid-request', 'Invalid query');
      const { root, taskId, service } = await scope(context);
      const signal = context.req.raw.signal;
      if (query.data.path !== undefined)
        return context.json(await service.diff(root, taskId, query.data.path, signal));
      return context.json(await service.list(root, taskId, signal));
    } catch (error) {
      return errorResponse(context, error);
    }
  });

  app.post(`${base}/apply`, async (context) => {
    const denied = requireLocal(context);
    if (denied !== undefined) return denied;
    try {
      await emptyBody(context);
      const { root, taskId, service } = await scope(context);
      return context.json(await service.apply(root, taskId));
    } catch (error) {
      return errorResponse(context, error);
    }
  });

  app.post(`${base}/discard`, async (context) => {
    const denied = requireLocal(context);
    if (denied !== undefined) return denied;
    try {
      await emptyBody(context);
      const { root, taskId, service } = await scope(context);
      await service.discard(root, taskId);
      return context.json({ status: 'discarded', taskId });
    } catch (error) {
      return errorResponse(context, error);
    }
  });
}
