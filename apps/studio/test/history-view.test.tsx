// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { groupByDay, HistoryView, historyDayLabel } from '../src/app/history-view.js';
import type { HistoryChild, HistoryItem } from '../src/features/history/history-types.js';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const base = {
  sessionId: 'session-1',
  turnId: 'turn-1',
  userMessageId: 'user-1',
  projectId: 'project-a',
  projectName: '项目 A',
  sessionTitle: '会话一',
  sessionArchived: false,
  createdAt: '2026-11-30T05:00:00.000Z',
  preview: '读取 README',
  status: 'completed',
  toolCalls: 0,
  failedToolCalls: 0,
  children: [],
} as const;

function item(id: string, overrides: Partial<HistoryItem> = {}): HistoryItem {
  return { ...base, executionId: id, ...overrides } as HistoryItem;
}

type Requests = string[];

function stubPages(
  pages: readonly (HistoryItem[] | { items: HistoryItem[]; nextCursor?: string })[],
) {
  const requests: Requests = [];
  let index = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      requests.push(String(input));
      const page = pages[Math.min(index++, pages.length - 1)]!;
      return Response.json(Array.isArray(page) ? { items: page } : page);
    }),
  );
  return requests;
}

const projects = [
  { id: 'project-a', name: '项目 A' },
  { id: 'project-b', name: '项目 B' },
];

function renderView(onOpenExecution = vi.fn()) {
  render(
    <HistoryView
      title="历史"
      description="跨项目的运行记录"
      projects={projects}
      onOpenExecution={onOpenExecution}
    />,
  );
  return onOpenExecution;
}

async function choose(label: string, option: string): Promise<void> {
  fireEvent.click(screen.getByRole('button', { name: label }));
  fireEvent.click(await screen.findByRole('menuitem', { name: option }));
}

describe('HistoryView content', () => {
  it('shows every field of a row, all six statuses and the archived mark', async () => {
    const rows = [
      item('e1', {
        status: 'completed',
        durationMs: 18_600,
        model: 'deepseek-chat',
        usage: { totalTokens: 12_400 },
        toolCalls: 3,
        failedToolCalls: 1,
      }),
      item('e2', { status: 'failed' }),
      item('e3', { status: 'stopped' }),
      item('e4', { status: 'step-limit' }),
      item('e5', { status: 'running' }),
      item('e6', { status: 'queued', sessionArchived: true, sessionTitle: '旧会话' }),
    ];
    stubPages([rows]);
    renderView();
    await screen.findByLabelText('执行记录时间线');
    const first = screen.getAllByRole('button', {
      name: /打开会话 会话一 的执行：读取 README/,
    })[0]!;
    expect(first.textContent).toContain('读取 README');
    expect(first.textContent).toContain('项目 A · 会话一');
    expect(first.textContent).toContain('18.6 秒');
    expect(first.textContent).toContain('deepseek-chat');
    expect(first.textContent).toContain('12k tokens');
    expect(first.textContent).toContain('3 次工具调用，1 次失败');
    for (const label of ['完成', '失败', '已停止', '步数上限', '运行中', '排队中']) {
      expect(screen.getAllByText(label).length).toBeGreaterThan(0);
    }
    expect(screen.getByText('已归档')).toBeTruthy();
  });

  it('groups rows by day with relative labels', () => {
    const now = new Date('2026-11-30T12:00:00');
    const today = '2026-11-30T05:00:00';
    const earlier = '2026-11-29T23:00:00';
    expect(historyDayLabel(new Date(today).toISOString(), now)).toBe('今天');
    expect(historyDayLabel(new Date(earlier).toISOString(), now)).toBe('昨天');
    expect(historyDayLabel(new Date('2026-11-20T08:00:00').toISOString(), now)).toBe('11月20日');
    expect(historyDayLabel(new Date('2025-12-01T08:00:00').toISOString(), now)).toBe(
      '2025年12月1日',
    );
    const groups = groupByDay(
      [
        item('a', { createdAt: new Date(today).toISOString() }),
        item('b', { createdAt: new Date(today).toISOString() }),
        item('c', { createdAt: new Date(earlier).toISOString() }),
      ],
      now,
    );
    expect(groups.map((group) => [group.label, group.items.length])).toEqual([
      ['今天', 2],
      ['昨天', 1],
    ]);
  });

  it('expands sub-task executions under their parent and opens either row', async () => {
    const { children: _none, ...childBase } = base;
    void _none;
    const child = {
      ...childBase,
      executionId: 'child-1',
      sessionId: 'child-session',
      taskId: 'task-1',
      title: '审查改动',
      preview: '审查改动',
      status: 'running',
      sessionTitle: '子会话',
    } as HistoryChild;
    stubPages([[item('parent', { children: [child] })]]);
    const onOpen = renderView();
    await screen.findByLabelText('执行记录时间线');
    expect(screen.queryByLabelText('子任务执行')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '1 个子任务' }));
    const children = screen.getByLabelText('子任务执行');
    fireEvent.click(within(children).getByRole('button', { name: /打开会话 子会话/ }));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ executionId: 'child-1' }));
    fireEvent.click(screen.getByRole('button', { name: /打开会话 会话一 的执行/ }));
    expect(onOpen).toHaveBeenLastCalledWith(expect.objectContaining({ executionId: 'parent' }));
  });

  it('keeps the first line readable when a row has no text', async () => {
    stubPages([[item('e1', { preview: '' })]]);
    renderView();
    await screen.findByText('（无文字内容）');
  });
});

describe('HistoryView states', () => {
  it('shows the empty state, then the filtered empty state with a reset', async () => {
    const requests = stubPages([[]]);
    renderView();
    await screen.findByText('暂无历史记录');
    await choose('状态筛选', '失败');
    await screen.findByText('没有符合条件的记录');
    expect(requests.at(-1)).toContain('status=failed');
    fireEvent.click(screen.getByRole('button', { name: '清除筛选' }));
    await screen.findByText('暂无历史记录');
    expect(requests.at(-1)).not.toContain('status=');
  });

  it('shows a load error with a retry that reloads the first page', async () => {
    let calls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        calls += 1;
        return calls === 1
          ? Response.json(
              { error: { code: 'execution-history-unavailable', message: '历史暂不可用' } },
              { status: 503 },
            )
          : Response.json({ items: [item('e1')] });
      }),
    );
    renderView();
    expect((await screen.findByRole('alert')).textContent).toContain('历史暂不可用');
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    await screen.findByLabelText('执行记录时间线');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('rejects a malformed response instead of rendering it', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ items: [{ executionId: 'x' }] })),
    );
    renderView();
    expect((await screen.findByRole('alert')).textContent).toContain('数据格式无效');
  });
});

describe('HistoryView filters', () => {
  it('sends the project, status and range filters', async () => {
    const requests = stubPages([[item('e1')]]);
    renderView();
    await screen.findByLabelText('执行记录时间线');
    expect(requests[0]).toBe('/executions?limit=50');
    await choose('项目筛选', '项目 B');
    await waitFor(() => expect(requests.at(-1)).toContain('projectId=project-b'));
    await choose('状态筛选', '步数上限');
    await waitFor(() => expect(requests.at(-1)).toContain('status=step-limit'));
    await choose('时间范围', '最近 7 天');
    await waitFor(() => expect(requests.at(-1)).toMatch(/since=\d{4}-\d{2}-\d{2}T/));
    const last = new URL(requests.at(-1)!, 'http://x');
    const since = Date.parse(last.searchParams.get('since')!);
    expect(Date.now() - since).toBeGreaterThan(6.9 * 24 * 3600 * 1000);
    expect(Date.now() - since).toBeLessThan(7.1 * 24 * 3600 * 1000);
    expect(last.searchParams.get('projectId')).toBe('project-b');
    expect(last.searchParams.get('status')).toBe('step-limit');
    expect(last.searchParams.get('cursor')).toBeNull();
  });

  it('starts today at local midnight', async () => {
    const requests = stubPages([[item('e1')]]);
    renderView();
    await screen.findByLabelText('执行记录时间线');
    await choose('时间范围', '今天');
    await waitFor(() => expect(requests.at(-1)).toContain('since='));
    const since = new Date(new URL(requests.at(-1)!, 'http://x').searchParams.get('since')!);
    expect([since.getHours(), since.getMinutes(), since.getSeconds()]).toEqual([0, 0, 0]);
  });

  it('ignores a slow response that a newer filter has already replaced', async () => {
    const resolvers: ((response: Response) => void)[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_input: RequestInfo | URL, init?: RequestInit) =>
          new Promise<Response>((resolve, reject) => {
            resolvers.push(resolve);
            init?.signal?.addEventListener('abort', () =>
              reject(new DOMException('aborted', 'AbortError')),
            );
          }),
      ),
    );
    renderView();
    await choose('状态筛选', '失败');
    await waitFor(() => expect(resolvers).toHaveLength(2));
    resolvers[1]!(Response.json({ items: [item('fresh', { preview: '新结果' })] }));
    await screen.findByText('新结果');
    // The first request was aborted; even if it resolved later it must not appear.
    resolvers[0]!(Response.json({ items: [item('stale', { preview: '旧结果' })] }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByText('旧结果')).toBeNull();
  });
});

describe('HistoryView paging', () => {
  it('loads the next page with the cursor from the button', async () => {
    const requests = stubPages([
      { items: [item('e1', { preview: '第一页' })], nextCursor: 'cursor_1' },
      { items: [item('e2', { preview: '第二页' })] },
    ]);
    renderView();
    await screen.findByText('第一页');
    fireEvent.click(screen.getByRole('button', { name: '加载更多' }));
    await screen.findByText('第二页');
    expect(screen.getByText('第一页')).toBeTruthy();
    expect(requests[1]).toContain('cursor=cursor_1');
    expect(screen.queryByRole('button', { name: '加载更多' })).toBeNull();
  });

  it('loads more when the end sentinel scrolls into view', async () => {
    const observers: { callback: IntersectionObserverCallback }[] = [];
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(callback: IntersectionObserverCallback) {
          observers.push({ callback });
        }
        observe(): void {}
        disconnect(): void {}
        unobserve(): void {}
      },
    );
    const requests = stubPages([
      { items: [item('e1', { preview: '第一页' })], nextCursor: 'cursor_1' },
      { items: [item('e2', { preview: '第二页' })] },
    ]);
    renderView();
    await screen.findByText('第一页');
    await waitFor(() => expect(observers.length).toBeGreaterThan(0));
    act(() => {
      observers
        .at(-1)!
        .callback(
          [{ isIntersecting: true } as IntersectionObserverEntry],
          {} as IntersectionObserver,
        );
    });
    await screen.findByText('第二页');
    expect(requests).toHaveLength(2);
  });

  it('does not show the empty state while a continuation cursor remains', async () => {
    stubPages([
      { items: [], nextCursor: 'cursor_scan' },
      { items: [item('e1', { preview: '后面才有' })] },
    ]);
    renderView();
    await screen.findByRole('button', { name: '加载更多' });
    expect(screen.queryByText('暂无历史记录')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '加载更多' }));
    await screen.findByText('后面才有');
  });
});
