// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentTaskPanel } from '../src/features/tasks/task-panel.js';
import type { AgentTaskView } from '../src/features/tasks/task-types.js';

const taskId = '00000000-0000-4000-8000-000000000001';
const task: AgentTaskView = {
  taskId,
  rootSessionId: 'root',
  parentSessionId: 'root',
  parentTurnId: 'turn',
  childSessionId: '00000000-0000-4000-8000-000000000002',
  childExecutionId: '00000000-0000-4000-8000-000000000003',
  childTurnId: '00000000-0000-4000-8000-000000000004',
  title: '改文件',
  access: 'workspace',
  isolation: 'worktree',
  permissionMode: 'ask',
  acceptedAt: '2026-11-30T00:00:00.000Z',
  settledAt: '2026-11-30T00:00:08.000Z',
  status: 'completed',
  resultKind: 'none',
  preview: '',
  previewTruncated: false,
  pendingApprovalIds: [],
  pendingApprovalCount: 0,
};
const changes = {
  taskId,
  branch: 'weave/task-00000000',
  projectId: 'p',
  files: [
    { path: 'src/a.ts', status: 'modified' },
    { path: 'b.txt', status: 'added' },
  ],
  filesTruncated: false,
  diffStat: ' src/a.ts | 2 +-\n b.txt | 1 +\n 2 files changed\n',
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function panel() {
  return render(
    <AgentTaskPanel tasks={[task]} pending={new Set()} onOpen={vi.fn()} onStop={vi.fn()} />,
  );
}

function stub(...responses: (Response | Error)[]) {
  const fetch = vi.fn();
  for (const response of responses) {
    if (response instanceof Error) fetch.mockRejectedValueOnce(response);
    else fetch.mockResolvedValueOnce(response);
  }
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

const failure = (status: number, code: string, message: string, extra = {}) =>
  Response.json({ error: { code, message, ...extra } }, { status });

describe('worktree task changes', () => {
  it('does not show changes for shared or unfinished tasks', () => {
    const fetch = stub();
    const { rerender } = render(
      <AgentTaskPanel
        tasks={[{ ...task, isolation: undefined }]}
        pending={new Set()}
        onOpen={vi.fn()}
        onStop={vi.fn()}
      />,
    );
    rerender(
      <AgentTaskPanel
        tasks={[{ ...task, status: 'running', settledAt: undefined }]}
        pending={new Set()}
        onOpen={vi.fn()}
        onStop={vi.fn()}
      />,
    );
    expect(fetch).not.toHaveBeenCalled();
    expect(screen.queryByText('应用到项目')).toBeNull();
  });

  it('lists the changed files with the branch and opens one diff on click', async () => {
    const fetch = stub(
      Response.json(changes),
      Response.json({
        path: 'src/a.ts',
        diff: 'diff --git a/src/a.ts b/src/a.ts\n@@ -1 +1 @@\n-old\n+new\n',
        truncated: false,
      }),
    );
    panel();
    expect(await screen.findByText('改动 2 个文件')).toBeDefined();
    expect(screen.getByText('weave/task-00000000')).toBeDefined();
    expect(screen.getByText('新增')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: '查看改动：src/a.ts' }));
    const diff = await screen.findByLabelText('文件改动');
    expect(diff.textContent).toContain('+new');
    expect(diff.textContent).not.toContain('diff --git');
    expect(String(fetch.mock.calls[1]?.[0])).toContain(
      `/sessions/root/tasks/${taskId}/changes?path=src%2Fa.ts`,
    );
    fireEvent.click(screen.getByRole('button', { name: '查看改动：src/a.ts' }));
    expect(screen.queryByLabelText('文件改动')).toBeNull();
  });

  it('applies the changes with the user action and reports the result', async () => {
    const fetch = stub(
      Response.json(changes),
      Response.json({
        status: 'applied',
        branch: changes.branch,
        files: changes.files,
        filesTruncated: false,
      }),
    );
    panel();
    fireEvent.click(await screen.findByRole('button', { name: '应用到项目：改文件' }));
    expect(await screen.findByText(/已把 2 个文件的改动应用到项目/)).toBeDefined();
    const [url, init] = fetch.mock.calls[1] as [string, RequestInit];
    expect(url).toContain(`/sessions/root/tasks/${taskId}/apply`);
    expect(init).toMatchObject({ method: 'POST', body: '{}' });
    expect(screen.queryByText('应用到项目')).toBeNull();
  });

  it('shows the conflicting files and keeps both actions available', async () => {
    stub(
      Response.json(changes),
      failure(409, 'task-changes-conflict', '改动与项目里的当前内容冲突，没有写入任何文件', {
        conflicts: ['src/a.ts'],
      }),
    );
    panel();
    fireEvent.click(await screen.findByRole('button', { name: '应用到项目：改文件' }));
    expect((await screen.findByRole('alert')).textContent).toContain('没有写入任何文件');
    const list = screen.getByRole('list', { name: '冲突的文件' });
    expect(list.textContent).toBe('src/a.ts');
    expect(
      (screen.getByRole('button', { name: '应用到项目：改文件' }) as HTMLButtonElement).disabled,
    ).toBe(false);
    expect(screen.getByRole('button', { name: '丢弃：改文件' })).toBeDefined();
  });

  it('asks for confirmation before discarding', async () => {
    const fetch = stub(Response.json(changes), Response.json({ status: 'discarded', taskId }));
    panel();
    fireEvent.click(await screen.findByRole('button', { name: '丢弃：改文件' }));
    expect(fetch).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(screen.getByRole('button', { name: '丢弃：改文件' })).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: '丢弃：改文件' }));
    fireEvent.click(screen.getByRole('button', { name: '确认丢弃：改文件' }));
    expect(await screen.findByText('已丢弃这个子任务的改动。')).toBeDefined();
    expect(String(fetch.mock.calls[1]?.[0])).toContain(`/tasks/${taskId}/discard`);
  });

  it('explains a task whose worktree is already gone', async () => {
    stub(failure(404, 'task-changes-not-found', '找不到'));
    panel();
    expect(await screen.findByText('这个子任务的改动已应用、丢弃或清理。')).toBeDefined();
  });

  it('shows the Server message when applying is refused for a remote peer', async () => {
    stub(
      Response.json(changes),
      failure(
        403,
        'task-changes-local-only',
        '应用或丢弃子任务改动只能在运行 Weave 的这台电脑上进行',
      ),
    );
    panel();
    fireEvent.click(await screen.findByRole('button', { name: '应用到项目：改文件' }));
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain('只能在运行 Weave 的这台电脑上进行'),
    );
  });
});
