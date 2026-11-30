import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { userMessageSchema } from '@weave/protocol';
import {
  AgentExecutionError,
  agentExecutionLaunchSchema,
  type AgentExecutionService,
} from '@weave/runtime';
import { WorkspaceStoreError } from '@weave/workspace';
import { ExecutionHttpError, readExecutionJson } from './agent-execution-guard.js';
import { SessionServiceError, type SessionService } from './session-service.js';

export interface SessionForkAppOptions {
  readonly sessionService?: SessionService | undefined;
  readonly agentExecutionService?: AgentExecutionService | undefined;
}

/** The edited message: text and images only, like a normal submission. */
const forkRequestSchema = z
  .object({
    requestId: z.string().min(1).max(240),
    turnId: z.string().min(1).max(240),
    message: userMessageSchema,
  })
  .strict();

/** Execution failures that leave no acceptance behind; the new Session is then discarded. */
const definiteAdmissionFailures = new Set([
  'execution-invalid-input',
  'execution-queue-full',
  'execution-request-conflict',
  'execution-task-session-read-only',
  'execution-file-too-large',
  'execution-output-limit',
]);

function errorBody(code: string, message: string) {
  return { error: { code, message } };
}

function failure(context: Context, error: unknown): Response {
  if (error instanceof ExecutionHttpError)
    return context.json(errorBody(error.code, error.message), error.status);
  if (error instanceof SessionServiceError) {
    const status =
      error.code === 'session-not-found' || error.code === 'session-fork-turn-not-found'
        ? 404
        : error.code === 'session-deleted'
          ? 410
          : error.code === 'session-fork-settings-unavailable' ||
              error.code === 'session-fork-history-invalid' ||
              error.code === 'session-projection-invalid'
            ? 422
            : 409;
    return context.json(errorBody(error.code, error.message), status);
  }
  if (error instanceof AgentExecutionError) {
    const status =
      error.code === 'execution-invalid-input'
        ? 400
        : error.code === 'execution-queue-full' || error.code === 'execution-request-conflict'
          ? 409
          : 503;
    return context.json(errorBody(error.code, error.message), status);
  }
  if (error instanceof WorkspaceStoreError)
    return context.json(
      errorBody(error.code, error.message),
      error.code === 'workspace-project-not-found' ? 404 : 409,
    );
  return context.json(
    errorBody('session-fork-unavailable', 'The fork could not be completed'),
    503,
  );
}

/**
 * `POST /sessions/:sessionId/fork`: edit a finished user message and continue
 * from there in a new Session. Validation and transport only; the copy belongs
 * to the Session service and the first run to the execution service.
 */
export function registerSessionForkRoutes(app: Hono, options: SessionForkAppOptions): void {
  app.post('/sessions/:sessionId/fork', async (context) => {
    try {
      if (new URL(context.req.url).searchParams.size !== 0)
        throw new ExecutionHttpError(
          400,
          'execution-invalid-input',
          'Query parameters are not accepted',
        );
      const parsed = forkRequestSchema.safeParse(
        await readExecutionJson(context.req.raw, 20 * 1024 * 1024),
      );
      if (
        !parsed.success ||
        !parsed.data.message.content.some((part) => part.type === 'text' || part.type === 'image')
      )
        throw new ExecutionHttpError(400, 'execution-invalid-input', 'Fork input is invalid');
      const sessionId = z.string().min(1).max(240).safeParse(context.req.param('sessionId'));
      if (!sessionId.success)
        throw new ExecutionHttpError(400, 'execution-invalid-input', 'Invalid Session identifier');
      const sessions = options.sessionService;
      const executions = options.agentExecutionService;
      if (sessions === undefined || executions === undefined)
        throw new AgentExecutionError('execution-closed', 'Background execution is unavailable');
      const { requestId, turnId, message } = parsed.data;
      const result = await sessions.fork(sessionId.data, { turnId, requestId }, async (created) => {
        const launch = agentExecutionLaunchSchema.safeParse({
          requestId,
          input: {
            ...created.request,
            // The forked Turn's settings, kept as recorded.
            userMessage: { role: 'user', content: message.content },
          },
        });
        try {
          if (!launch.success)
            throw new AgentExecutionError('execution-invalid-input', 'Fork input is invalid');
          return await executions.launch(created.detail.id, launch.data);
        } catch (error) {
          // A definite refusal leaves nothing accepted: do not keep an empty copy.
          if (error instanceof AgentExecutionError && definiteAdmissionFailures.has(error.code))
            await sessions.delete(created.detail.id).catch(() => undefined);
          throw error;
        }
      });
      return context.json({ session: result.detail, execution: result.admitted }, 201);
    } catch (error) {
      return failure(context, error);
    }
  });
}
