// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('../src/features/files-tree/file-diff-view.js', () => ({
  FileDiffView: ({ projectId, path }: { projectId: string; path: string }) => (
    <div data-testid="file-diff-view">{`改动预览 ${projectId}:${path}`}</div>
  ),
}));

import {
  GitApiError,
  commitGitChanges,
  createGitBranchRequest,
  fetchGitStatus,
} from '../src/features/git/git-api.js';
import { GitPanel, describeGitEntry } from '../src/features/git/git-panel.js';
import { panelDescriptor, isPanelKind } from '../src/features/panel/panel-registry.js';

type Handler = (url: string, init: RequestInit | undefined) => Response | Promise<Response>;

function installFetch(handler: Handler): ReturnType<typeof vi.fn> {
  const mock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
    handler(String(input), init),
  );
  vi.stubGlobal('fetch', mock);
  return mock;
}

const repositoryStatus = {
  isRepository: true,
  branch: 'main',
  head: 'a'.repeat(40),
  upstream: 'origin/main',
  ahead: 2,
  behind: 1,
  entries: [
    { path: 'src/a.ts', index: '.', workTree: 'M', kind: 'changed' },
    { path: 'src/b.ts', index: 'A', workTree: '.', kind: 'changed' },
    { path: 'new.txt', index: '.', workTree: '?', kind: 'untracked' },
    { path: 'src/c.ts', originalPath: 'src/old.ts', index: 'R', workTree: '.', kind: 'changed' },
  ],
};

const cleanStatus = { ...repositoryStatus, ahead: 0, behind: 0, upstream: null, entries: [] };

const props = {
  projectId: 'project-1',
  folderPath: '/work/repo',
  onSetFolder: vi.fn(),
  isRunning: false,
} as const;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('GitPanel', () => {
  it('is an addable panel kind, not pinned by default', () => {
    expect(isPanelKind('git')).toBe(true);
    expect(panelDescriptor('git')).toMatchObject({ label: 'Git', defaultPinned: false });
  });

  it('shows the branch, upstream with ahead and behind, and every changed file selected', async () => {
    installFetch(() => Response.json(repositoryStatus));
    render(<GitPanel {...props} />);

    expect(await screen.findByText('main')).toBeTruthy();
    expect(screen.getByText('origin/main')).toBeTruthy();
    expect(screen.getByLabelText('领先 2')).toBeTruthy();
    expect(screen.getByLabelText('落后 1')).toBeTruthy();
    for (const path of ['src/a.ts', 'src/b.ts', 'new.txt', 'src/c.ts']) {
      expect((screen.getByLabelText(`提交 ${path}`) as HTMLInputElement).checked).toBe(true);
    }
    expect(screen.getByText('未跟踪')).toBeTruthy();
    expect(screen.getByText('已暂存 · 新增')).toBeTruthy();
    expect(screen.getByRole('button', { name: '提交 4 个文件' }).hasAttribute('disabled')).toBe(
      true,
    );
  });

  it('describes entry states', () => {
    expect(describeGitEntry({ path: 'a', index: '.', workTree: 'D', kind: 'changed' })).toEqual({
      label: '删除',
      staged: false,
    });
    expect(describeGitEntry({ path: 'a', index: 'U', workTree: 'U', kind: 'conflicted' })).toEqual({
      label: '冲突',
      staged: false,
    });
  });

  it('opens the single-file diff when a file name is clicked', async () => {
    installFetch(() => Response.json(repositoryStatus));
    render(<GitPanel {...props} />);

    fireEvent.click(await screen.findByRole('button', { name: '查看 src/a.ts 的改动' }));

    expect((await screen.findByTestId('file-diff-view')).textContent).toBe(
      '改动预览 project-1:src/a.ts',
    );
    fireEvent.click(screen.getByRole('button', { name: '关闭改动' }));
    expect(screen.queryByTestId('file-diff-view')).toBeNull();
  });

  it('commits only the checked files, including the old path of a rename, then refreshes', async () => {
    let statusCalls = 0;
    const fetchMock = installFetch((url, init) => {
      if (url.endsWith('/git/commit')) {
        return Response.json({ commit: 'abc1234', summary: '修复登录', branch: 'main' });
      }
      expect(init?.method ?? 'GET').toBe('GET');
      statusCalls += 1;
      return Response.json(statusCalls === 1 ? repositoryStatus : cleanStatus);
    });
    render(<GitPanel {...props} />);
    await screen.findByText('main');

    fireEvent.click(screen.getByLabelText('提交 new.txt'));
    fireEvent.change(screen.getByLabelText('提交信息'), { target: { value: '  修复登录  ' } });
    fireEvent.click(screen.getByRole('button', { name: '提交 3 个文件' }));

    expect(await screen.findByText('已提交 abc1234：修复登录')).toBeTruthy();
    const commitCall = fetchMock.mock.calls.find(([url]) => String(url).endsWith('/git/commit'))!;
    const init = commitCall[1] as RequestInit;
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>)['Content-Type']).toBe('application/json');
    expect(JSON.parse(String(init.body))).toEqual({
      message: '修复登录',
      paths: ['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/old.ts'],
    });
    await screen.findByText('工作区干净，没有可提交的改动。');
    expect((screen.getByLabelText('提交信息') as HTMLTextAreaElement).value).toBe('');
  });

  it('shows the Server error and keeps the message when a commit fails', async () => {
    installFetch((url) =>
      url.endsWith('/git/commit')
        ? Response.json(
            { error: { code: 'git-command-failed', message: 'git commit 失败：lint failed' } },
            { status: 422 },
          )
        : Response.json(repositoryStatus),
    );
    render(<GitPanel {...props} />);
    await screen.findByText('main');

    fireEvent.change(screen.getByLabelText('提交信息'), { target: { value: 'wip' } });
    fireEvent.click(screen.getByRole('button', { name: '提交 4 个文件' }));

    expect((await screen.findByRole('alert')).textContent).toBe('git commit 失败：lint failed');
    expect((screen.getByLabelText('提交信息') as HTMLTextAreaElement).value).toBe('wip');
  });

  it('keeps commit disabled without a message or without any checked file', async () => {
    installFetch(() => Response.json(repositoryStatus));
    render(<GitPanel {...props} />);
    await screen.findByText('main');

    fireEvent.change(screen.getByLabelText('提交信息'), { target: { value: 'x' } });
    expect(screen.getByRole('button', { name: '提交 4 个文件' }).hasAttribute('disabled')).toBe(
      false,
    );
    fireEvent.click(screen.getByLabelText('全选改动文件'));
    expect(screen.getByRole('button', { name: '提交 0 个文件' }).hasAttribute('disabled')).toBe(
      true,
    );
    fireEvent.click(screen.getByLabelText('全选改动文件'));
    expect(screen.getByRole('button', { name: '提交 4 个文件' }).hasAttribute('disabled')).toBe(
      false,
    );
  });

  it('creates and switches to a new branch, then refreshes', async () => {
    let branch = 'main';
    const fetchMock = installFetch((url, init) => {
      if (url.endsWith('/git/branches')) {
        branch = JSON.parse(String(init?.body)).name as string;
        return Response.json({ branch });
      }
      return Response.json({ ...cleanStatus, branch });
    });
    render(<GitPanel {...props} />);
    await screen.findByText('main');

    expect(screen.getByRole('button', { name: '新建并切换' }).hasAttribute('disabled')).toBe(true);
    fireEvent.change(screen.getByLabelText('新分支名'), { target: { value: ' feat/login ' } });
    fireEvent.click(screen.getByRole('button', { name: '新建并切换' }));

    expect(await screen.findByText('已新建并切换到分支 feat/login')).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByText('feat/login', { selector: 'strong' })).toBeTruthy(),
    );
    const call = fetchMock.mock.calls.find(([url]) => String(url).endsWith('/git/branches'))!;
    expect(JSON.parse(String((call[1] as RequestInit).body))).toEqual({ name: 'feat/login' });
  });

  it('shows a Server error for a bad branch name', async () => {
    installFetch((url) =>
      url.endsWith('/git/branches')
        ? Response.json(
            { error: { code: 'git-invalid-argument', message: '分支名不合法：-x' } },
            { status: 400 },
          )
        : Response.json(cleanStatus),
    );
    render(<GitPanel {...props} />);
    await screen.findByText('main');

    fireEvent.change(screen.getByLabelText('新分支名'), { target: { value: '-x' } });
    fireEvent.click(screen.getByRole('button', { name: '新建并切换' }));

    expect((await screen.findByRole('alert')).textContent).toBe('分支名不合法：-x');
  });

  it('explains a folder that is not a Git repository', async () => {
    installFetch(() => Response.json({ isRepository: false }));
    render(<GitPanel {...props} />);

    expect(await screen.findByText('项目文件夹不是 Git 仓库。')).toBeTruthy();
    expect(screen.queryByLabelText('提交信息')).toBeNull();
  });

  it('asks for a project folder when none is set, without calling the Server', () => {
    const fetchMock = installFetch(() => Response.json(cleanStatus));
    const onSetFolder = vi.fn();
    render(<GitPanel {...props} folderPath={undefined} onSetFolder={onSetFolder} />);

    fireEvent.click(screen.getByRole('button', { name: '设置项目文件夹' }));
    expect(onSetFolder).toHaveBeenCalledOnce();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('asks to open a project first when there is none', () => {
    const fetchMock = installFetch(() => Response.json(cleanStatus));
    render(<GitPanel {...props} projectId={undefined} />);

    expect(screen.getByText('打开一个项目后查看它的 Git 状态。')).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('shows a load error with a retry button', async () => {
    let calls = 0;
    installFetch(() => {
      calls += 1;
      return calls === 1
        ? Response.json(
            { error: { code: 'git-timeout', message: 'git status 超时' } },
            { status: 504 },
          )
        : Response.json(cleanStatus);
    });
    render(<GitPanel {...props} />);

    expect((await screen.findByRole('alert')).textContent).toBe('git status 超时');
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByText('工作区干净，没有可提交的改动。')).toBeTruthy();
  });

  it('refreshes when an Agent run ends', async () => {
    const fetchMock = installFetch(() => Response.json(cleanStatus));
    const { rerender } = render(<GitPanel {...props} isRunning />);
    await screen.findByText('main');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    rerender(<GitPanel {...props} isRunning={false} />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  });
});

describe('Git API client', () => {
  it('fetches status and maps Server errors to GitApiError', async () => {
    installFetch((url) =>
      url.includes('missing')
        ? Response.json(
            { error: { code: 'workspace-project-not-found', message: 'Project was not found' } },
            { status: 404 },
          )
        : Response.json(repositoryStatus),
    );

    expect(await fetchGitStatus('p1')).toMatchObject({ isRepository: true, branch: 'main' });
    await expect(fetchGitStatus('missing')).rejects.toMatchObject({
      code: 'workspace-project-not-found',
      status: 404,
    });
  });

  it('rejects a malformed response and a network failure', async () => {
    installFetch(() => Response.json({ unexpected: true }));
    await expect(fetchGitStatus('p1')).rejects.toMatchObject({ code: 'git-invalid' });

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('offline');
      }),
    );
    await expect(commitGitChanges('p1', { message: 'x' })).rejects.toBeInstanceOf(GitApiError);
    await expect(createGitBranchRequest('p1', 'x')).rejects.toMatchObject({ code: 'git-network' });
  });
});
