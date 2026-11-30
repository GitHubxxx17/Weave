import { useEffect, useState } from 'react';
import { SearchApiError, searchSessions } from './search-api.js';
import type { SearchResult } from './search-types.js';

/** Quiet time after the last keystroke before the content search runs. */
export const contentSearchDebounceMs = 300;
/** Fewest characters (code points) that trigger a content search. */
export const contentSearchMinLength = 2;

export type ContentSearchState =
  | { readonly status: 'idle' }
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly message: string }
  | {
      readonly status: 'ready';
      readonly query: string;
      readonly results: readonly SearchResult[];
      readonly truncated: boolean;
    };

const idle: ContentSearchState = { status: 'idle' };

/** Number of Unicode code points, the unit the Server counts. */
export function queryLength(value: string): number {
  return Array.from(value).length;
}

/**
 * Debounced content search for the sidebar query. Only the newest query's
 * response is ever shown; a superseded request is aborted.
 */
export function useContentSearch(rawQuery: string): ContentSearchState {
  const query = rawQuery.trim();
  const active = queryLength(query) >= contentSearchMinLength;
  const [state, setState] = useState<ContentSearchState>(idle);

  useEffect(() => {
    if (!active) {
      setState(idle);
      return;
    }
    const abort = new AbortController();
    const timer = setTimeout(() => {
      setState({ status: 'loading' });
      searchSessions({ q: query }, { signal: abort.signal }).then(
        (response) => {
          if (abort.signal.aborted) return;
          setState({
            status: 'ready',
            query: response.query,
            results: response.results,
            truncated: response.truncated,
          });
        },
        (error: unknown) => {
          if (abort.signal.aborted) return;
          setState({
            status: 'error',
            message: error instanceof SearchApiError ? error.message : '内容搜索失败，请稍后重试',
          });
        },
      );
    }, contentSearchDebounceMs);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [active, query]);

  if (!active) return idle;
  // Results of an earlier query are never shown for the current one.
  return state.status === 'ready' && state.query !== query ? { status: 'loading' } : state;
}
