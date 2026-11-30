import { z } from 'zod';
import { runtimeApiUrl } from '../runtime/runtime-bridge.js';
import { historyPageSchema, type HistoryPage, type HistoryQuery } from './history-types.js';

/** A typed failure of the execution history request. */
export class HistoryApiError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status: number, options?: ErrorOptions) {
    super(message, options);
    this.name = 'HistoryApiError';
    this.code = code;
    this.status = status;
  }
}

const errorPayloadSchema = z.object({
  error: z.object({ code: z.string().min(1), message: z.string().min(1) }),
});

/** Builds the `/executions` URL; only supplied filters are sent. */
export function historyUrl(query: HistoryQuery): string {
  const params = new URLSearchParams();
  if (query.cursor !== undefined) params.set('cursor', query.cursor);
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.projectId !== undefined) params.set('projectId', query.projectId);
  if (query.status !== undefined) params.set('status', query.status);
  if (query.since !== undefined) params.set('since', query.since);
  const text = params.toString();
  return runtimeApiUrl(`/executions${text === '' ? '' : `?${text}`}`);
}

/** Reads one page of the cross-project execution timeline. */
export async function listExecutionHistory(
  query: HistoryQuery,
  options?: { readonly signal?: AbortSignal },
): Promise<HistoryPage> {
  let response: Response;
  try {
    response = await fetch(historyUrl(query), {
      method: 'GET',
      ...(options?.signal === undefined ? {} : { signal: options.signal }),
    });
  } catch (error) {
    if (options?.signal?.aborted === true) throw error;
    throw new HistoryApiError('history-network', '无法连接到本地服务', 0, { cause: error });
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch (error) {
    throw new HistoryApiError('history-protocol', '本地服务返回了无效响应', response.status, {
      cause: error,
    });
  }
  if (!response.ok) {
    const parsed = errorPayloadSchema.safeParse(payload);
    throw new HistoryApiError(
      parsed.success ? parsed.data.error.code : 'history-protocol',
      parsed.success ? parsed.data.error.message : '本地服务错误响应格式无效',
      response.status,
    );
  }
  const page = historyPageSchema.safeParse(payload);
  if (!page.success) {
    throw new HistoryApiError('history-protocol', '本地服务返回的数据格式无效', response.status, {
      cause: page.error,
    });
  }
  return page.data;
}
