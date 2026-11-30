import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { WorkspaceStoreError } from '@weave/workspace';
import {
  decodeHistoryCursor,
  defaultHistoryLimit,
  executionHistoryStatuses,
  ExecutionHistoryError,
  maxHistoryLimit,
  type ExecutionHistoryService,
} from './execution-history.js';

/** Dependencies of the cross-session execution history route. */
export interface ExecutionHistoryAppOptions {
  readonly executionHistoryService?: ExecutionHistoryService | undefined;
}

const identifierSchema = z.string().min(1).max(240);
const queryKeys = new Set(['cursor', 'limit', 'projectId', 'status', 'since']);

function invalidQuery(context: Context): Response {
  return context.json(
    {
      error: {
        code: 'execution-history-invalid-query',
        message: 'Invalid execution history query',
      },
    },
    400,
  );
}

/**
 * Registers `GET /executions`. The route is read-only; the global local request
 * guard admits only trusted Host and Origin values before it runs.
 */
export function registerExecutionHistoryRoutes(
  app: Hono,
  options: ExecutionHistoryAppOptions,
): void {
  app.get('/executions', async (context) => {
    context.header('Cache-Control', 'no-store');
    const service = options.executionHistoryService;
    if (service === undefined) {
      return context.json(
        {
          error: {
            code: 'execution-history-unavailable',
            message: 'Execution history is unavailable',
          },
        },
        503,
      );
    }
    const params = new URL(context.req.url).searchParams;
    for (const key of params.keys()) {
      if (!queryKeys.has(key) || params.getAll(key).length > 1) return invalidQuery(context);
    }
    const cursorText = params.get('cursor') ?? undefined;
    const cursor = cursorText === undefined ? undefined : decodeHistoryCursor(cursorText);
    const limit = z
      .string()
      .regex(/^\d{1,3}$/)
      .transform(Number)
      .pipe(z.number().int().min(1).max(maxHistoryLimit))
      .optional()
      .safeParse(params.get('limit') ?? undefined);
    const projectId = identifierSchema.optional().safeParse(params.get('projectId') ?? undefined);
    const status = z
      .enum(executionHistoryStatuses)
      .optional()
      .safeParse(params.get('status') ?? undefined);
    const since = z.iso
      .datetime()
      .optional()
      .safeParse(params.get('since') ?? undefined);
    if (
      (cursorText !== undefined && cursor === undefined) ||
      !limit.success ||
      !projectId.success ||
      !status.success ||
      !since.success
    ) {
      return invalidQuery(context);
    }
    try {
      return context.json(
        await service.list({
          limit: limit.data ?? defaultHistoryLimit,
          ...(cursor === undefined ? {} : { cursor }),
          ...(projectId.data === undefined ? {} : { projectId: projectId.data }),
          ...(status.data === undefined ? {} : { status: status.data }),
          ...(since.data === undefined ? {} : { since: since.data }),
        }),
      );
    } catch (error) {
      if (error instanceof WorkspaceStoreError && error.code === 'workspace-project-not-found') {
        return context.json({ error: { code: error.code, message: error.message } }, 404);
      }
      if (error instanceof ExecutionHistoryError) {
        return context.json({ error: { code: error.code, message: error.message } }, 503);
      }
      return context.json(
        {
          error: {
            code: 'execution-history-unavailable',
            message: 'Execution history could not be read; retry the request',
          },
        },
        503,
      );
    }
  });
}
