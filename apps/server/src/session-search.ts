import {
  SessionProjectionError,
  type SearchDocument,
  type SessionEventStore,
  type SessionProjection,
  type SessionProjectionCache,
  type SessionSearchIndex,
} from '@weave/session';
import { WorkspaceStoreError, type ProjectStore } from '@weave/workspace';

export const minSearchQueryLength = 2;
export const maxSearchQueryLength = 100;
export const defaultSearchLimit = 20;
export const maxSearchLimit = 50;
/** Hits shown per session. */
export const maxHitsPerSession = 3;
/** Characters of context on each side of a match. */
export const snippetContext = 40;
/** Time after which the remaining sessions are left out and `truncated` is set. */
export const defaultSearchDeadlineMs = 2000;

/** A match range inside `text`, in UTF-16 code units; `end` is exclusive. */
export interface SnippetRange {
  readonly start: number;
  readonly end: number;
}

/** Plain text plus structured highlight ranges; never markup. */
export interface SearchSnippet {
  readonly text: string;
  readonly ranges: readonly SnippetRange[];
  readonly leadingEllipsis: boolean;
  readonly trailingEllipsis: boolean;
}

export interface SessionSearchHit {
  readonly kind: 'title' | 'user' | 'assistant';
  readonly messageId?: string;
  readonly turnId?: string;
  readonly snippet: SearchSnippet;
}

export interface SessionSearchResult {
  readonly sessionId: string;
  readonly projectId: string;
  readonly projectName: string;
  readonly sessionTitle: string;
  readonly archived: boolean;
  readonly hits: readonly SessionSearchHit[];
}

export interface SessionSearchResponse {
  readonly query: string;
  readonly mode: 'fts5' | 'scan';
  readonly truncated: boolean;
  readonly results: readonly SessionSearchResult[];
}

export interface SessionSearchQuery {
  readonly q: string;
  readonly projectId?: string;
  readonly limit?: number;
}

export interface SessionSearchService {
  search(query: SessionSearchQuery): Promise<SessionSearchResponse>;
}

export class SessionSearchError extends Error {
  readonly code = 'session-search-unavailable';

  constructor(message: string) {
    super(message);
    this.name = 'SessionSearchError';
  }
}

export interface SessionSearchOptions {
  readonly projectStore: ProjectStore;
  readonly sessionStore: SessionEventStore;
  readonly projectionCache: SessionProjectionCache;
  readonly deadlineMs?: number;
  readonly now?: () => number;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Cuts about `snippetContext` characters around the first match and returns every
 * match inside the cut as a range. Returns `undefined` when the text does not
 * contain the query.
 */
export function buildSnippet(text: string, query: string): SearchSnippet | undefined {
  const matches = [...text.matchAll(new RegExp(escapeRegExp(query), 'giu'))];
  const first = matches[0];
  if (first === undefined) return undefined;
  let start = Math.max(0, first.index - snippetContext);
  let end = Math.min(text.length, first.index + first[0].length + snippetContext);
  // Never cut a surrogate pair in half.
  if (start > 0 && /[\uDC00-\uDFFF]/.test(text.charAt(start))) start += 1;
  if (end < text.length && /[\uD800-\uDBFF]/.test(text.charAt(end - 1))) end -= 1;
  const ranges: SnippetRange[] = [];
  for (const match of matches) {
    const from = match.index;
    const to = from + match[0].length;
    if (from >= start && to <= end) ranges.push({ start: from - start, end: to - start });
  }
  return {
    text: text.slice(start, end),
    ranges,
    leadingEllipsis: start > 0,
    trailingEllipsis: end < text.length,
  };
}

/** Searches message text and titles across Projects through the Store's derived index. */
export function createSessionSearchService(options: SessionSearchOptions): SessionSearchService {
  const index: SessionSearchIndex | undefined = options.sessionStore.searchIndex;
  const deadlineMs = options.deadlineMs ?? defaultSearchDeadlineMs;
  const now = options.now ?? Date.now;

  return {
    async search(query) {
      if (index === undefined) {
        throw new SessionSearchError('The Session Store does not provide search');
      }
      const startedAt = now();
      const limit = Math.min(query.limit ?? defaultSearchLimit, maxSearchLimit);
      const projects = await options.projectStore.listProjects();
      if (query.projectId !== undefined && !projects.some(({ id }) => id === query.projectId)) {
        throw new WorkspaceStoreError(
          'workspace-project-not-found',
          `Project ${query.projectId} does not exist`,
        );
      }
      const projectOfSession = new Map<string, { id: string; name: string }>();
      for (const project of projects) {
        if (query.projectId !== undefined && project.id !== query.projectId) continue;
        for (const ref of await options.projectStore.listSessionRefs(project.id)) {
          projectOfSession.set(ref.sessionId, { id: project.id, name: project.name });
        }
      }
      const documents = await index.search({
        text: query.q,
        sessionIds: [...projectOfSession.keys()],
        limit: Math.min(limit * 8, 500),
      });
      const bySession = new Map<string, SearchDocument[]>();
      for (const document of documents) {
        const group = bySession.get(document.sessionId);
        if (group === undefined) bySession.set(document.sessionId, [document]);
        else group.push(document);
      }

      const results: SessionSearchResult[] = [];
      let truncated = false;
      for (const [sessionId, group] of bySession) {
        if (results.length === limit) break;
        if (now() - startedAt > deadlineMs) {
          truncated = true;
          break;
        }
        const project = projectOfSession.get(sessionId);
        if (project === undefined) continue;
        let projection: SessionProjection | undefined;
        try {
          projection = await options.projectionCache.project(sessionId);
        } catch (error) {
          if (error instanceof SessionProjectionError) continue;
          throw error;
        }
        // Deleted sessions are never shown, even if a stale index row remains.
        if (
          projection === undefined ||
          projection.deletedAt !== undefined ||
          projection.agentTasks?.origin !== undefined
        ) {
          continue;
        }
        // A fork repeats the messages before the edit. The source Session keeps them in its
        // results; the fork lists only messages of its own, unless the source is gone.
        let copiedMessageIds: ReadonlySet<string> = new Set();
        if (projection.forkedFrom !== undefined) {
          let source: SessionProjection | undefined;
          try {
            source = await options.projectionCache.project(projection.forkedFrom.sessionId);
          } catch (error) {
            if (!(error instanceof SessionProjectionError)) throw error;
          }
          if (source !== undefined && source.deletedAt === undefined)
            copiedMessageIds = new Set(
              source.messages.flatMap((entry) =>
                entry.messageId === undefined ? [] : [entry.messageId],
              ),
            );
        }
        const hits: SessionSearchHit[] = [];
        for (const document of group) {
          if (hits.length === maxHitsPerSession) break;
          if (document.messageId !== undefined && copiedMessageIds.has(document.messageId))
            continue;
          const snippet = buildSnippet(document.text, query.q);
          if (snippet === undefined) continue;
          const turnId =
            document.messageId === undefined
              ? undefined
              : projection.messages.find((entry) => entry.messageId === document.messageId)?.turnId;
          hits.push({
            kind: document.kind,
            ...(document.messageId === undefined ? {} : { messageId: document.messageId }),
            ...(turnId === undefined ? {} : { turnId }),
            snippet,
          });
        }
        if (hits.length === 0) continue;
        results.push({
          sessionId,
          projectId: project.id,
          projectName: project.name,
          sessionTitle: projection.title ?? '未命名会话',
          archived: projection.archivedAt !== undefined,
          hits,
        });
      }
      return { query: query.q, mode: index.mode, truncated, results };
    },
  };
}
