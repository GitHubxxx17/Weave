import { z } from 'zod';
import { runtimeApiUrl } from '../runtime/runtime-bridge.js';
import { searchResponseSchema, type SearchResponse } from './search-types.js';

/** A typed failure of the content search request. */
export class SearchApiError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status: number, options?: ErrorOptions) {
    super(message, options);
    this.name = 'SearchApiError';
    this.code = code;
    this.status = status;
  }
}

const errorPayloadSchema = z.object({
  error: z.object({ code: z.string().min(1), message: z.string().min(1) }),
});

/** Builds the `/search/sessions` URL. */
export function searchUrl(query: {
  readonly q: string;
  readonly projectId?: string;
  readonly limit?: number;
}): string {
  const params = new URLSearchParams({ q: query.q });
  if (query.projectId !== undefined) params.set('projectId', query.projectId);
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  return runtimeApiUrl(`/search/sessions?${params.toString()}`);
}

/** Searches session titles and message text across Projects. */
export async function searchSessions(
  query: { readonly q: string; readonly projectId?: string; readonly limit?: number },
  options?: { readonly signal?: AbortSignal },
): Promise<SearchResponse> {
  let response: Response;
  try {
    response = await fetch(searchUrl(query), {
      method: 'GET',
      ...(options?.signal === undefined ? {} : { signal: options.signal }),
    });
  } catch (error) {
    if (options?.signal?.aborted === true) throw error;
    throw new SearchApiError('search-network', '无法连接到本地服务', 0, { cause: error });
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch (error) {
    throw new SearchApiError('search-protocol', '本地服务返回了无效响应', response.status, {
      cause: error,
    });
  }
  if (!response.ok) {
    const parsed = errorPayloadSchema.safeParse(payload);
    throw new SearchApiError(
      parsed.success ? parsed.data.error.code : 'search-protocol',
      parsed.success ? parsed.data.error.message : '本地服务错误响应格式无效',
      response.status,
    );
  }
  const parsed = searchResponseSchema.safeParse(payload);
  if (!parsed.success) {
    throw new SearchApiError('search-protocol', '本地服务返回的数据格式无效', response.status, {
      cause: parsed.error,
    });
  }
  return parsed.data;
}
