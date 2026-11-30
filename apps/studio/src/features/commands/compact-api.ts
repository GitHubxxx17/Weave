import { z } from 'zod';
import { runtimeApiUrl } from '../runtime/runtime-bridge.js';
import { CommandApiError } from './command-api.js';

const tokenCountSchema = z.number().int().nonnegative();

/** The answer of `POST /sessions/:sessionId/compact`. */
export const compactResultSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('compacted'),
    compaction: z.object({
      compactionId: z.string().min(1),
      trigger: z.enum(['auto', 'overflow', 'manual']),
      coveredThroughMessageId: z.string().min(1),
      coveredThroughSequence: z.number().int().positive(),
      provider: z.string().min(1),
      model: z.string().min(1),
      tokensBefore: tokenCountSchema,
      tokensAfter: tokenCountSchema,
    }),
  }),
  z.object({ status: z.literal('skipped'), reason: z.literal('nothing-to-compact') }),
]);

export type CompactResult = z.infer<typeof compactResultSchema>;

export interface CompactRequest {
  readonly provider: string;
  readonly model: string;
  readonly reasoningEffort?: string | undefined;
}

const errorBodySchema = z.object({
  error: z.object({ code: z.string().min(1), message: z.string().min(1) }),
});

/**
 * Asks the Server to summarize the Session's older history now. The Server
 * refuses with 409 while the Session has a running or queued execution.
 */
export async function compactSession(
  sessionId: string,
  request: CompactRequest,
  signal?: AbortSignal,
): Promise<CompactResult> {
  let response: Response;
  try {
    response = await fetch(runtimeApiUrl(`/sessions/${encodeURIComponent(sessionId)}/compact`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider: request.provider,
        model: request.model,
        ...(request.reasoningEffort === undefined
          ? {}
          : { reasoningEffort: request.reasoningEffort }),
      }),
      ...(signal === undefined ? {} : { signal }),
    });
  } catch (error: unknown) {
    if (signal?.aborted === true) throw error;
    throw new CommandApiError('command-network', '无法连接到本地服务', 0);
  }
  const payload: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const failure = errorBodySchema.safeParse(payload);
    throw new CommandApiError(
      failure.success ? failure.data.error.code : 'compact-request-failed',
      failure.success ? failure.data.error.message : '压缩上下文失败',
      response.status,
    );
  }
  const parsed = compactResultSchema.safeParse(payload);
  if (!parsed.success) {
    throw new CommandApiError(
      'compact-invalid-response',
      '压缩结果的响应格式不正确',
      response.status,
    );
  }
  return parsed.data;
}
