import { useCallback, useEffect, useRef, useState } from 'react';
import { HistoryApiError, listExecutionHistory } from './history-api.js';
import type { HistoryItem, HistoryQuery, HistoryRange, HistoryStatus } from './history-types.js';

/** Rows requested per page. */
export const historyPageSize = 50;

export interface HistoryFilters {
  readonly projectId: string | null;
  readonly status: HistoryStatus | null;
  readonly range: HistoryRange;
}

export const defaultHistoryFilters: HistoryFilters = {
  projectId: null,
  status: null,
  range: 'all',
};

/** The earliest acceptance time (ISO) a range admits; `undefined` means no lower bound. */
export function historySince(range: HistoryRange, now: Date = new Date()): string | undefined {
  if (range === 'all') return undefined;
  if (range === 'today') {
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    return start.toISOString();
  }
  const days = range === '7d' ? 7 : 30;
  return new Date(now.getTime() - days * 24 * 60 * 60 * 1000).toISOString();
}

export function historyQuery(filters: HistoryFilters, cursor?: string): HistoryQuery {
  const since = historySince(filters.range);
  return {
    limit: historyPageSize,
    ...(cursor === undefined ? {} : { cursor }),
    ...(filters.projectId === null ? {} : { projectId: filters.projectId }),
    ...(filters.status === null ? {} : { status: filters.status }),
    ...(since === undefined ? {} : { since }),
  };
}

export interface ExecutionHistoryState {
  readonly items: readonly HistoryItem[];
  readonly hasMore: boolean;
  /** First page of the current filters is loading. */
  readonly loading: boolean;
  readonly loadingMore: boolean;
  readonly error: string | null;
  readonly loadMore: () => void;
  readonly reload: () => void;
}

function messageOf(error: unknown): string {
  return error instanceof HistoryApiError ? error.message : '无法读取历史记录，请稍后重试';
}

/**
 * Loads the execution timeline for the given filters with cursor paging.
 *
 * A filter change or reload starts over and abandons any request still in
 * flight, so a slow earlier response can never overwrite a newer one.
 */
export function useExecutionHistory(filters: HistoryFilters): ExecutionHistoryState {
  const [items, setItems] = useState<readonly HistoryItem[]>([]);
  const [cursor, setCursor] = useState<string | undefined>();
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const generation = useRef(0);
  const controller = useRef<AbortController | null>(null);
  const filtersRef = useRef(filters);
  filtersRef.current = filters;

  useEffect(() => {
    const current = ++generation.current;
    controller.current?.abort();
    const abort = new AbortController();
    controller.current = abort;
    setItems([]);
    setCursor(undefined);
    setError(null);
    setLoading(true);
    setLoadingMore(false);
    listExecutionHistory(historyQuery(filtersRef.current), { signal: abort.signal }).then(
      (page) => {
        if (generation.current !== current) return;
        setItems(page.items);
        setCursor(page.nextCursor);
        setLoading(false);
      },
      (caught: unknown) => {
        if (generation.current !== current || abort.signal.aborted) return;
        setError(messageOf(caught));
        setLoading(false);
      },
    );
    return () => abort.abort();
  }, [filters.projectId, filters.status, filters.range, reloadKey]);

  const loadMore = useCallback(() => {
    if (cursor === undefined || loading || loadingMore) return;
    const current = generation.current;
    const abort = new AbortController();
    controller.current = abort;
    setLoadingMore(true);
    setError(null);
    listExecutionHistory(historyQuery(filtersRef.current, cursor), { signal: abort.signal }).then(
      (page) => {
        if (generation.current !== current) return;
        setItems((existing) => [...existing, ...page.items]);
        setCursor(page.nextCursor);
        setLoadingMore(false);
      },
      (caught: unknown) => {
        if (generation.current !== current || abort.signal.aborted) return;
        setError(messageOf(caught));
        setLoadingMore(false);
      },
    );
  }, [cursor, loading, loadingMore]);

  const reload = useCallback(() => setReloadKey((key) => key + 1), []);

  return { items, hasMore: cursor !== undefined, loading, loadingMore, error, loadMore, reload };
}
