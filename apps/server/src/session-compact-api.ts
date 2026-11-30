import { AgentExecutionError, AgentTaskError, type CompactionOutcome } from '@weave/runtime';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { agentTaskErrorResponse } from './agent-task-api.js';
import { SessionServiceError, type SessionService } from './session-service.js';

/** Runs one manual compaction while the Session has no running or queued execution. */
export interface SessionCompactionService {
  compact(input: {
    readonly sessionId: string;
    readonly provider: string;
    readonly model: string;
    readonly reasoningEffort?: string | undefined;
    readonly signal: AbortSignal;
  }): Promise<CompactionOutcome>;
}

/** Dependencies of `POST /sessions/:sessionId/compact`. */
export interface SessionCompactAppOptions {
  readonly sessionCompaction?: SessionCompactionService | undefined;
  readonly sessionService?: SessionService | undefined;
}

const compactRequestSchema = z
  .object({
    provider: z.string().min(1).max(240),
    model: z.string().min(1).max(240),
    reasoningEffort: z.string().min(1).max(240).optional(),
  })
  .strict();

const statusByCode: Readonly<Record<string, 400 | 404 | 409 | 410 | 502 | 503>> = {
  'invalid-request': 400,
  'agent-provider-unavailable': 400,
  'session-not-found': 404,
  'session-deleted': 410,
  'session-archived': 409,
  'execution-busy': 409,
  'execution-closed': 503,
  'compaction-unavailable': 503,
};

function jsonError(context: Context, code: string, message: string): Response {
  return context.json({ error: { code, message } }, statusByCode[code] ?? 502);
}

/**
 * Mounts manual context compaction. Handlers stay thin: the Runtime owns the
 * summary call and the append-only fact; admission goes through the execution
 * service's Session gate, so it never overlaps a run or a queued execution.
 */
export function registerSessionCompactRoutes(app: Hono, options: SessionCompactAppOptions): void {
  app.post('/sessions/:sessionId/compact', async (context) => {
    const service = options.sessionCompaction;
    if (service === undefined || options.sessionService === undefined) {
      return jsonError(context, 'compaction-unavailable', 'Context compaction is not available');
    }
    let body: unknown;
    try {
      body = (await context.req.json()) as unknown;
    } catch {
      return jsonError(context, 'invalid-request', 'Request body is invalid');
    }
    const parsed = compactRequestSchema.safeParse(body);
    if (!parsed.success) {
      return jsonError(context, 'invalid-request', 'Compaction request is invalid');
    }
    const sessionId = context.req.param('sessionId');
    try {
      const detail = await options.sessionService.get(sessionId);
      if (detail.deletedAt !== undefined) {
        return jsonError(context, 'session-deleted', 'Session was deleted');
      }
      if (detail.archivedAt !== undefined) {
        return jsonError(context, 'session-archived', '已归档的会话不能压缩，请先恢复');
      }
      const outcome = await service.compact({
        sessionId,
        provider: parsed.data.provider,
        model: parsed.data.model,
        ...(parsed.data.reasoningEffort === undefined
          ? {}
          : { reasoningEffort: parsed.data.reasoningEffort }),
        signal: context.req.raw.signal,
      });
      if (outcome.status === 'failed') {
        return jsonError(context, outcome.reason, outcome.message);
      }
      return context.json(outcome);
    } catch (error) {
      if (error instanceof AgentTaskError) return agentTaskErrorResponse(context, error);
      if (error instanceof AgentExecutionError || error instanceof SessionServiceError) {
        const message =
          error.code === 'execution-busy'
            ? '会话有正在运行或排队中的执行，请等待结束后再压缩'
            : error.message;
        return jsonError(context, error.code, message);
      }
      return jsonError(context, 'compaction-failed', 'Context compaction failed');
    }
  });
}
