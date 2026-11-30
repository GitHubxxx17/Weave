import type { Hono } from 'hono';
import { z } from 'zod';
import { codePointLength } from '@weave/session';
import { WorkspaceStoreError } from '@weave/workspace';
import {
  defaultSearchLimit,
  maxSearchLimit,
  maxSearchQueryLength,
  minSearchQueryLength,
  SessionSearchError,
  type SessionSearchService,
} from './session-search.js';

/** Dependencies of the content search route. */
export interface SessionSearchAppOptions {
  readonly sessionSearchService?: SessionSearchService | undefined;
}

const queryKeys = new Set(['q', 'projectId', 'limit']);
const failure = (code: string, message: string) => ({ error: { code, message } });

/**
 * Registers `GET /search/sessions`. Read-only; the global local request guard
 * admits only trusted Host and Origin values before it runs.
 */
export function registerSessionSearchRoutes(app: Hono, options: SessionSearchAppOptions): void {
  app.get('/search/sessions', async (context) => {
    context.header('Cache-Control', 'no-store');
    const service = options.sessionSearchService;
    if (service === undefined) {
      return context.json(
        failure('session-search-unavailable', 'Session search is unavailable'),
        503,
      );
    }
    const params = new URL(context.req.url).searchParams;
    const invalid = () =>
      context.json(failure('session-search-invalid-query', 'Invalid session search query'), 400);
    for (const key of params.keys()) {
      if (!queryKeys.has(key) || params.getAll(key).length > 1) return invalid();
    }
    const q = (params.get('q') ?? '').trim();
    const length = codePointLength(q);
    if (length < minSearchQueryLength || length > maxSearchQueryLength) return invalid();
    const projectId = z
      .string()
      .min(1)
      .max(240)
      .optional()
      .safeParse(params.get('projectId') ?? undefined);
    const limit = z
      .string()
      .regex(/^\d{1,2}$/)
      .transform(Number)
      .pipe(z.number().int().min(1).max(maxSearchLimit))
      .optional()
      .safeParse(params.get('limit') ?? undefined);
    if (!projectId.success || !limit.success) return invalid();
    try {
      return context.json(
        await service.search({
          q,
          limit: limit.data ?? defaultSearchLimit,
          ...(projectId.data === undefined ? {} : { projectId: projectId.data }),
        }),
      );
    } catch (error) {
      if (error instanceof WorkspaceStoreError && error.code === 'workspace-project-not-found') {
        return context.json(failure(error.code, error.message), 404);
      }
      if (error instanceof SessionSearchError) {
        return context.json(failure(error.code, error.message), 503);
      }
      return context.json(
        failure('session-search-unavailable', 'Session search failed; retry the request'),
        503,
      );
    }
  });
}
