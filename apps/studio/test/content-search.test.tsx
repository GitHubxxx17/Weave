// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ContentMatches, SnippetText } from '../src/app/content-matches.js';
import { searchSessions, searchUrl } from '../src/features/search/search-api.js';
import type { SearchResult } from '../src/features/search/search-types.js';
import { useContentSearch } from '../src/features/search/use-content-search.js';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const result = (overrides: Partial<SearchResult> = {}): SearchResult => ({
  sessionId: 's1',
  projectId: 'p1',
  projectName: '项目 A',
  sessionTitle: '修复缓存',
  archived: false,
  hits: [
    {
      kind: 'user',
      messageId: 'm1',
      turnId: 't1',
      snippet: {
        text: '请检查缓存为什么变慢',
        ranges: [{ start: 3, end: 5 }],
        leadingEllipsis: true,
        trailingEllipsis: false,
      },
    },
  ],
  ...overrides,
});

function stubSearch(
  responses: (Partial<{ results: SearchResult[]; truncated: boolean }> | Error)[],
) {
  const urls: string[] = [];
  let index = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      urls.push(String(input));
      const next = responses[Math.min(index++, responses.length - 1)]!;
      if (init?.signal?.aborted) throw new DOMException('aborted', 'AbortError');
      if (next instanceof Error) {
        return Response.json(
          { error: { code: 'session-search-unavailable', message: '搜索暂不可用' } },
          { status: 503 },
        );
      }
      const query = new URL(String(input), 'http://x').searchParams.get('q')!;
      return Response.json({
        query,
        mode: 'fts5',
        truncated: next.truncated ?? false,
        results: next.results ?? [],
      });
    }),
  );
  return urls;
}

describe('useContentSearch', () => {
  beforeEach(() => vi.useFakeTimers());

  it('waits 300 ms of quiet and needs at least 2 characters', async () => {
    const urls = stubSearch([{ results: [result()] }]);
    const { result: hook, rerender } = renderHook(({ q }) => useContentSearch(q), {
      initialProps: { q: '缓' },
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(urls).toEqual([]);
    expect(hook.current.status).toBe('idle');

    rerender({ q: '缓存' });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(299);
    });
    expect(urls).toEqual([]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(urls).toHaveLength(1);
    expect(urls[0]).toBe(searchUrl({ q: '缓存' }));
    expect(hook.current.status).toBe('ready');
  });

  it('debounces typing into one request and counts code points, not UTF-16 units', async () => {
    const urls = stubSearch([{ results: [] }]);
    const { rerender } = renderHook(({ q }) => useContentSearch(q), {
      initialProps: { q: '缓存' },
    });
    for (const q of ['缓存a', '缓存ab', '缓存abc']) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });
      rerender({ q });
    }
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain('q=%E7%BC%93%E5%AD%98abc');
    // One astral character is a single code point: not enough yet.
    rerender({ q: '😀' });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(urls).toHaveLength(1);
  });

  it('never shows results of an earlier query and clears when the query shrinks', async () => {
    stubSearch([{ results: [result()] }]);
    const { result: hook, rerender } = renderHook(({ q }) => useContentSearch(q), {
      initialProps: { q: '缓存' },
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(hook.current.status).toBe('ready');
    rerender({ q: '缓存的' });
    expect(hook.current.status).toBe('loading');
    rerender({ q: '缓' });
    expect(hook.current.status).toBe('idle');
  });

  it('reports a failed search', async () => {
    stubSearch([new Error('down')]);
    const { result: hook } = renderHook(() => useContentSearch('缓存'));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(hook.current).toEqual({ status: 'error', message: '搜索暂不可用' });
  });
});

describe('search API client', () => {
  it('rejects responses with unknown fields or out-of-range highlights', async () => {
    const bad = result();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          query: 'x',
          mode: 'fts5',
          truncated: false,
          results: [{ ...bad, html: '<b>x</b>' }],
        }),
      ),
    );
    await expect(searchSessions({ q: 'xx' })).rejects.toThrow('数据格式无效');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          query: 'x',
          mode: 'fts5',
          truncated: false,
          results: [
            {
              ...bad,
              hits: [
                {
                  kind: 'user',
                  snippet: {
                    text: 'ab',
                    ranges: [{ start: 0, end: 9 }],
                    leadingEllipsis: false,
                    trailingEllipsis: false,
                  },
                },
              ],
            },
          ],
        }),
      ),
    );
    await expect(searchSessions({ q: 'xx' })).rejects.toThrow('数据格式无效');
  });
});

describe('ContentMatches rendering', () => {
  it('renders snippet content as plain text with structured highlights only', () => {
    const payload = '<img src=x onerror="alert(1)"><script>alert(2)</script>命中';
    const { container } = render(
      <SnippetText
        snippet={{
          text: payload,
          ranges: [{ start: payload.length - 2, end: payload.length }],
          leadingEllipsis: false,
          trailingEllipsis: true,
        }}
      />,
    );
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('script')).toBeNull();
    expect(container.textContent).toBe(`${payload}…`);
    const marks = container.querySelectorAll('mark');
    expect(marks).toHaveLength(1);
    expect(marks[0]!.textContent).toBe('命中');
  });

  it('shows loading, empty, error and truncated states', () => {
    const open = vi.fn();
    const { rerender } = render(<ContentMatches state={{ status: 'idle' }} onOpen={open} />);
    expect(screen.queryByLabelText('内容匹配')).toBeNull();
    rerender(<ContentMatches state={{ status: 'loading' }} onOpen={open} />);
    expect(screen.getByText('正在搜索会话内容…')).toBeTruthy();
    rerender(
      <ContentMatches
        state={{ status: 'ready', query: 'x', results: [], truncated: false }}
        onOpen={open}
      />,
    );
    expect(screen.getByText('没有内容匹配的会话')).toBeTruthy();
    rerender(<ContentMatches state={{ status: 'error', message: '搜索暂不可用' }} onOpen={open} />);
    expect(screen.getByRole('alert').textContent).toBe('搜索暂不可用');
    rerender(
      <ContentMatches
        state={{ status: 'ready', query: 'x', results: [result()], truncated: true }}
        onOpen={open}
      />,
    );
    expect(screen.getByText(/结果过多/)).toBeTruthy();
  });

  it('lists hits per session, marks archived sessions and reports the clicked hit', () => {
    const open = vi.fn();
    const archived = result({ sessionId: 's2', sessionTitle: '旧会话', archived: true });
    render(
      <ContentMatches
        state={{ status: 'ready', query: '缓存', results: [result(), archived], truncated: false }}
        onOpen={open}
      />,
    );
    expect(screen.getByText('已归档')).toBeTruthy();
    expect(screen.getAllByRole('button')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: '打开会话 修复缓存 的你匹配' }));
    expect(open).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 's1' }),
      result().hits[0],
    );
    expect(document.querySelector('mark')?.textContent).toBe('缓存');
  });
});
