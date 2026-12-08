// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

vi.mock('../src/features/files-tree/file-diff-view.js', () => ({
  FileDiffView: () => <div />,
  CapturedFileDiffView: ({
    path,
    oldContent,
    newContent,
    existedBefore,
  }: {
    path: string;
    oldContent: string;
    newContent: string;
    existedBefore: boolean;
  }) => (
    <div data-testid="captured-diff-view">
      {`提交改动 ${path}|${oldContent}|${newContent}|${String(existedBefore)}`}
    </div>
  ),
}));

import { GitPanel } from '../src/features/git/git-panel.js';
import {
  GitHistory,
  describeCommitFile,
  formatRelativeTime,
  gitHistoryPageSize,
} from '../src/features/git/git-history.js';
import { fetchGitCommitFiles, fetchGitLog } from '../src/features/git/git-api.js';

type Handler = (url: string) => Response | Promise<Response>;

function installFetch(handler: Handler): ReturnType<typeof vi.fn> {
  const mock = vi.fn(async (input: RequestInfo | URL) => handler(String(input)));
  vi.stubGlobal('fetch', mock);
  return mock;
}

const now = Date.parse('2026-12-01T12:00:00.000Z');

function commit(index: number, overrides: Record<string, unknown> = {}) {
  const sha = index.toString(16).padStart(7, '0').padEnd(40, '0');
  return {
    sha,
    shortSha: sha.slice(0, 7),
    subject: `提交说明 ${index}`,
    authorName: '作者',
    authorEmail: 'a@example.com',
    authoredAt: new Date(now - index * 60_000).toISOString(),
    refs: [],
    ...overrides,
  };
}

const cleanStatus = {
  isRepository: true,
  branch: 'main',
  head: 'a'.repeat(40),
  upstream: null,
  ahead: 0,
  behind: 0,
  entries: [],
};

/** Captures IntersectionObserver callbacks so a test can scroll the sentinel into view. */
function installObserver(): { trigger: () => void; triggerAll: () => void; created: () => number } {
  const callbacks: IntersectionObserverCallback[] = [];
  const everCreated: IntersectionObserverCallback[] = [];
  class FakeObserver {
    private readonly callback: IntersectionObserverCallback;
    constructor(callback: IntersectionObserverCallback) {
      this.callback = callback;
      callbacks.push(callback);
      everCreated.push(callback);
    }
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {
      callbacks.splice(callbacks.indexOf(this.callback), 1);
    }
    takeRecords(): IntersectionObserverEntry[] {
      return [];
    }
  }
  vi.stubGlobal('IntersectionObserver', FakeObserver);
  return {
    /** Fires every observer ever created, including ones already disconnected (a late callback). */
    triggerAll: () => {
      for (const callback of [...everCreated]) {
        callback(
          [{ isIntersecting: true } as IntersectionObserverEntry],
          {} as IntersectionObserver,
        );
      }
    },
    created: () => everCreated.length,
    trigger: () => {
      const callback = callbacks[callbacks.length - 1];
      callback?.(
        [{ isIntersecting: true } as IntersectionObserverEntry],
        {} as IntersectionObserver,
      );
    },
  };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('formatRelativeTime', () => {
  const at = (ms: number): string => new Date(now - ms).toISOString();
  it('uses 刚刚 / 分钟 / 小时 / 天 / date', () => {
    expect(formatRelativeTime(at(5_000), now)).toBe('刚刚');
    expect(formatRelativeTime(at(26 * 60_000), now)).toBe('26分钟');
    expect(formatRelativeTime(at(2 * 3_600_000 + 5_000), now)).toBe('2小时');
    expect(formatRelativeTime(at(3 * 86_400_000), now)).toBe('3天');
    expect(formatRelativeTime(at(45 * 86_400_000), now)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(formatRelativeTime(new Date(now + 60_000).toISOString(), now)).toBe('刚刚');
    expect(formatRelativeTime('not a date', now)).toBe('');
  });

  it('labels file states', () => {
    expect(describeCommitFile({ status: 'A', path: 'a' })).toBe('新增');
    expect(describeCommitFile({ status: 'M', path: 'a' })).toBe('修改');
    expect(describeCommitFile({ status: 'D', path: 'a' })).toBe('删除');
    expect(describeCommitFile({ status: 'R', path: 'a', originalPath: 'b' })).toBe('重命名');
  });
});

describe('GitHistory', () => {
  it('lists commits with short id, subject, author, relative time and ref badges', async () => {
    installFetch(() =>
      Response.json({
        isRepository: true,
        hasMore: false,
        commits: [
          commit(1, {
            refs: [
              { name: 'HEAD', kind: 'head' },
              { name: 'main', kind: 'branch' },
              { name: 'origin/main', kind: 'remote' },
              { name: 'v1', kind: 'tag' },
            ],
          }),
          commit(2),
        ],
      }),
    );
    render(<GitHistory projectId="p1" revision={0} />);

    const head = await screen.findByRole('button', { name: /提交说明 1$/ });
    expect(within(head).getByText('0000001').tagName).toBe('CODE');
    expect(within(head).getByText('HEAD').className).toContain('git-history-ref-head');
    expect(within(head).getByText('main').className).toContain('git-history-ref-branch');
    expect(within(head).getByText('origin/main').className).toContain('git-history-ref-remote');
    expect(within(head).getByText('v1').className).toContain('git-history-ref-tag');
    expect(head.className).toContain('git-history-row-head');
    expect(head.getAttribute('title')).toBe('提交说明 1');
    expect(within(head).getByText(/作者 · /)).toBeTruthy();
    const other = screen.getByRole('button', { name: /提交说明 2$/ });
    expect(other.className).not.toContain('git-history-row-head');
    expect(screen.getByText('已加载 2 条（全部）')).toBeTruthy();
  });

  it('shows an empty state for a repository without commits', async () => {
    installFetch(() => Response.json({ isRepository: true, commits: [], hasMore: false }));
    render(<GitHistory projectId="p1" revision={0} />);
    expect(await screen.findByText('还没有提交。')).toBeTruthy();
  });

  it('shows a load error', async () => {
    installFetch(() =>
      Response.json({ error: { code: 'git-timeout', message: 'git log 超时' } }, { status: 504 }),
    );
    render(<GitHistory projectId="p1" revision={0} />);
    expect((await screen.findByRole('alert')).textContent).toBe('git log 超时');
  });

  it('loads 50 commits first and the next page when the end scrolls into view', async () => {
    const observer = installObserver();
    const fetchMock = installFetch((url) => {
      const skip = Number(new URL(url, 'http://x').searchParams.get('skip'));
      if (skip === 0) {
        return Response.json({
          isRepository: true,
          hasMore: true,
          commits: Array.from({ length: gitHistoryPageSize }, (_, n) => commit(n + 1)),
        });
      }
      return Response.json({
        isRepository: true,
        hasMore: false,
        commits: Array.from({ length: 5 }, (_, n) => commit(gitHistoryPageSize + n + 1)),
      });
    });
    render(<GitHistory projectId="p1" revision={0} />);

    await screen.findByRole('button', { name: /提交说明 50$/ });
    // The commit is in the DOM before the passive effect that builds the observer has run.
    await waitFor(() => expect(observer.created()).toBeGreaterThan(0));
    expect(screen.getByText('已加载 50 条')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '加载更多' })).toBeNull();
    const first = new URL(String(fetchMock.mock.calls[0]?.[0]), 'http://x');
    expect(first.searchParams.get('limit')).toBe('50');
    expect(first.searchParams.get('skip')).toBe('0');

    act(() => observer.trigger());
    await screen.findByRole('button', { name: /提交说明 55$/ });
    const second = new URL(String(fetchMock.mock.calls[1]?.[0]), 'http://x');
    expect(second.searchParams.get('skip')).toBe('50');
    expect(screen.getByText('已加载 55 条（全部）')).toBeTruthy();

    act(() => observer.trigger());
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not request again when a stale observer callback fires after the last page', async () => {
    const observer = installObserver();
    const fetchMock = installFetch((url) => {
      const skip = Number(new URL(url, 'http://x').searchParams.get('skip'));
      return Response.json({
        isRepository: true,
        hasMore: skip === 0,
        commits:
          skip === 0
            ? Array.from({ length: gitHistoryPageSize }, (_, n) => commit(n + 1))
            : Array.from({ length: 5 }, (_, n) => commit(gitHistoryPageSize + n + 1)),
      });
    });
    render(<GitHistory projectId="p1" revision={0} />);
    await screen.findByRole('button', { name: /提交说明 50$/ });
    // The commit is in the DOM before the passive effect that builds the observer has run.
    await waitFor(() => expect(observer.created()).toBeGreaterThan(0));

    act(() => observer.trigger());
    await screen.findByText('已加载 55 条（全部）');
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // The observer built while hasMore was true fires after the list is complete.
    act(() => observer.triggerAll());
    await act(async () => {
      await Promise.resolve();
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('sends one request when the end is reported twice before the page arrives', async () => {
    const observer = installObserver();
    let release: (() => void) | undefined;
    const fetchMock = installFetch(async (url) => {
      const skip = Number(new URL(url, 'http://x').searchParams.get('skip'));
      if (skip === 0) {
        return Response.json({
          isRepository: true,
          hasMore: true,
          commits: Array.from({ length: gitHistoryPageSize }, (_, n) => commit(n + 1)),
        });
      }
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return Response.json({
        isRepository: true,
        hasMore: false,
        commits: Array.from({ length: 5 }, (_, n) => commit(gitHistoryPageSize + n + 1)),
      });
    });
    render(<GitHistory projectId="p1" revision={0} />);
    await screen.findByRole('button', { name: /提交说明 50$/ });
    // The commit is in the DOM before the passive effect that builds the observer has run.
    await waitFor(() => expect(observer.created()).toBeGreaterThan(0));

    act(() => {
      observer.trigger();
      observer.trigger();
    });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    act(() => observer.trigger());
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await act(async () => {
      release?.();
    });
    await screen.findByText('已加载 55 条（全部）');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('offers a button when scroll detection is unavailable', async () => {
    vi.stubGlobal('IntersectionObserver', undefined);
    installFetch((url) => {
      const skip = Number(new URL(url, 'http://x').searchParams.get('skip'));
      return Response.json({
        isRepository: true,
        hasMore: skip === 0,
        commits: [commit(skip === 0 ? 1 : 2)],
      });
    });
    render(<GitHistory projectId="p1" revision={0} />);
    fireEvent.click(await screen.findByRole('button', { name: '加载更多' }));
    expect(await screen.findByRole('button', { name: /提交说明 2$/ })).toBeTruthy();
  });

  it('expands a commit into its files, opens a file diff and collapses again', async () => {
    const first = commit(1);
    const fetchMock = installFetch((url) => {
      if (url.includes('/file?')) {
        return Response.json({
          isRepository: true,
          path: 'src/a.ts',
          oldContent: 'old\n',
          newContent: 'new\n',
          truncated: false,
        });
      }
      if (url.includes('/git/commits/')) {
        return Response.json({
          isRepository: true,
          truncated: false,
          files: [
            { status: 'M', path: 'src/a.ts' },
            { status: 'A', path: 'src/b.ts' },
            { status: 'D', path: 'gone.ts' },
            { status: 'R', path: 'new-name.ts', originalPath: 'old-name.ts' },
          ],
        });
      }
      return Response.json({ isRepository: true, commits: [first], hasMore: false });
    });
    render(<GitHistory projectId="p1" revision={0} />);

    const row = await screen.findByRole('button', { name: /提交说明 1$/ });
    expect(row.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(row);
    expect(row.getAttribute('aria-expanded')).toBe('true');

    const file = await screen.findByRole('button', { name: '查看 src/a.ts 在 0000001 的改动' });
    expect(within(file).getByText('修改')).toBeTruthy();
    expect(screen.getByText('新增')).toBeTruthy();
    expect(screen.getByText('删除')).toBeTruthy();
    expect(screen.getByText('old-name.ts → new-name.ts')).toBeTruthy();
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain(`/git/commits/${first.sha}`);

    fireEvent.click(file);
    expect((await screen.findByTestId('captured-diff-view')).textContent).toBe(
      '提交改动 src/a.ts|old\n|new\n|true',
    );
    expect(String(fetchMock.mock.calls[2]?.[0])).toContain(
      `/git/commits/${first.sha}/file?path=src%2Fa.ts`,
    );

    fireEvent.click(screen.getByRole('button', { name: '关闭改动' }));
    expect(screen.queryByTestId('captured-diff-view')).toBeNull();

    fireEvent.click(row);
    expect(row.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('button', { name: /查看 src\/a.ts/ })).toBeNull();
  });

  it('asks for the parent side of a renamed file by its original path', async () => {
    const fetchMock = installFetch((url) => {
      if (url.includes('/file?')) {
        return Response.json({
          isRepository: true,
          path: 'new.ts',
          oldContent: 'same\n',
          newContent: 'same\n',
          truncated: false,
        });
      }
      if (url.includes('/git/commits/')) {
        return Response.json({
          isRepository: true,
          truncated: false,
          files: [{ status: 'R', path: 'new.ts', originalPath: 'old.ts' }],
        });
      }
      return Response.json({ isRepository: true, commits: [commit(1)], hasMore: false });
    });
    render(<GitHistory projectId="p1" revision={0} />);
    fireEvent.click(await screen.findByRole('button', { name: /提交说明 1$/ }));
    fireEvent.click(await screen.findByRole('button', { name: /查看 new.ts/ }));
    expect(await screen.findByText('文件内容没有变化（仅重命名或权限变化）。')).toBeTruthy();
    expect(screen.queryByTestId('captured-diff-view')).toBeNull();
    expect(String(fetchMock.mock.calls[2]?.[0])).toContain('/file?path=new.ts&oldPath=old.ts');
  });

  it('shows a new file as having no earlier content', async () => {
    installFetch((url) => {
      if (url.includes('/file?')) {
        return Response.json({
          isRepository: true,
          path: 'n.ts',
          oldContent: null,
          newContent: 'x\n',
          truncated: true,
        });
      }
      if (url.includes('/git/commits/')) {
        return Response.json({
          isRepository: true,
          truncated: false,
          files: [{ status: 'A', path: 'n.ts' }],
        });
      }
      return Response.json({ isRepository: true, commits: [commit(1)], hasMore: false });
    });
    render(<GitHistory projectId="p1" revision={0} />);
    fireEvent.click(await screen.findByRole('button', { name: /提交说明 1$/ }));
    fireEvent.click(await screen.findByRole('button', { name: /查看 n.ts/ }));
    expect((await screen.findByTestId('captured-diff-view')).textContent).toBe(
      '提交改动 n.ts||x\n|false',
    );
    expect(screen.getByText('文件较大，只比较了前 1 MiB。')).toBeTruthy();
  });

  it('reloads the list when the revision changes', async () => {
    let subject = '旧提交';
    const fetchMock = installFetch(() =>
      Response.json({
        isRepository: true,
        commits: [commit(1, { subject })],
        hasMore: false,
      }),
    );
    const { rerender } = render(<GitHistory projectId="p1" revision={0} />);
    await screen.findByRole('button', { name: /旧提交$/ });
    subject = '新提交';
    rerender(<GitHistory projectId="p1" revision={1} />);
    await screen.findByRole('button', { name: /新提交$/ });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('GitPanel history integration', () => {
  it('refreshes status and history together from the refresh button', async () => {
    const fetchMock = installFetch((url) =>
      url.includes('/git/log')
        ? Response.json({ isRepository: true, commits: [commit(1)], hasMore: false })
        : Response.json(cleanStatus),
    );
    render(
      <GitPanel projectId="p1" folderPath="/work/repo" onSetFolder={vi.fn()} isRunning={false} />,
    );
    await screen.findByRole('button', { name: /提交说明 1$/ });
    const count = (part: string): number =>
      fetchMock.mock.calls.filter(([url]) => String(url).includes(part)).length;
    expect(count('/git/log')).toBe(1);

    fireEvent.click(screen.getByRole('button', { name: '刷新 Git 状态' }));
    await waitFor(() => expect(count('/git/log')).toBe(2));
    expect(count('/git/status')).toBe(2);
  });

  it('refreshes the history after a commit', async () => {
    let commits = [commit(1)];
    installFetch((url) => {
      if (url.includes('/git/log')) {
        return Response.json({ isRepository: true, commits, hasMore: false });
      }
      if (url.endsWith('/git/commit')) {
        commits = [commit(2, { subject: '刚提交的' }), ...commits];
        return Response.json({ commit: 'abc1234', summary: '刚提交的', branch: 'main' });
      }
      return Response.json({
        ...cleanStatus,
        entries:
          commits.length > 1 ? [] : [{ path: 'a.ts', index: '.', workTree: 'M', kind: 'changed' }],
      });
    });
    render(
      <GitPanel projectId="p1" folderPath="/work/repo" onSetFolder={vi.fn()} isRunning={false} />,
    );
    await screen.findByText('1 个改动');
    fireEvent.change(screen.getByLabelText('提交信息'), { target: { value: '刚提交的' } });
    fireEvent.click(screen.getByRole('button', { name: '提交 1 个文件' }));
    await screen.findByRole('button', { name: /刚提交的$/ });
    expect(await screen.findByText('干净')).toBeTruthy();
  });
});

describe('Git history API client', () => {
  it('builds the log URL and parses the response', async () => {
    const fetchMock = installFetch(() =>
      Response.json({ isRepository: true, commits: [commit(1)], hasMore: false }),
    );
    const page = await fetchGitLog('p 1', { limit: 20, skip: 40 });
    expect(page.isRepository && page.commits).toHaveLength(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain(
      '/projects/p%201/git/log?limit=20&skip=40',
    );
  });

  it('rejects a malformed history response', async () => {
    installFetch(() =>
      Response.json({ isRepository: true, commits: [{ sha: 1 }], hasMore: false }),
    );
    await expect(fetchGitLog('p1')).rejects.toMatchObject({ code: 'git-invalid' });
    installFetch(() => Response.json({ isRepository: true, files: [{ status: 'X', path: 'a' }] }));
    await expect(fetchGitCommitFiles('p1', 'abc1234')).rejects.toMatchObject({
      code: 'git-invalid',
    });
  });

  it('maps an unknown commit to a typed error', async () => {
    installFetch(() =>
      Response.json(
        { error: { code: 'git-commit-not-found', message: '找不到提交' } },
        { status: 404 },
      ),
    );
    await expect(fetchGitCommitFiles('p1', 'deadbeef')).rejects.toMatchObject({
      code: 'git-commit-not-found',
      status: 404,
    });
  });
});
