// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  decideApproval,
  readCommandSummary,
  readEditFileSummary,
  readGitBranchSummary,
  readGitCommitSummary,
  readWriteFileSummary,
  subscribeApprovals,
  type ApprovalRequest,
} from '../src/features/approvals/approval-api.js';
import { ApprovalPanel } from '../src/features/approvals/approval-panel.js';

const pendingWrite: ApprovalRequest = {
  approvalId: 'approval-1',
  toolCallId: 'call-1',
  toolName: 'write_file',
  operation: 'workspace.write_file',
  summary: '写入 Workspace 文件 notes.md',
  risk: 'high',
  inputSummary: { path: 'notes.md', bytes: 12, overwrite: true },
  sessionId: 'session-1',
  status: 'pending',
  createdAt: '2026-11-17T08:00:00.000Z',
};

const longCommand = `echo ${'很长的测试命令 '.repeat(30)}&& git status --short`;

const pendingCommand: ApprovalRequest = {
  approvalId: 'approval-2',
  toolCallId: 'call-2',
  toolName: 'run_command',
  operation: 'shell.run_command',
  summary: `运行命令：${longCommand.slice(0, 120)}…`,
  risk: 'high',
  inputSummary: { command: longCommand, cwd: 'packages/app', timeoutMs: 120_000 },
  status: 'pending',
  createdAt: '2026-11-19T02:00:00.000Z',
};

const pendingEdit: ApprovalRequest = {
  approvalId: 'approval-3',
  toolCallId: 'call-3',
  toolName: 'edit_file',
  operation: 'workspace.edit_file',
  summary: '编辑 Workspace 文件 src/app.ts',
  risk: 'medium',
  inputSummary: {
    path: 'src/app.ts',
    replacements: 1,
    linesAdded: 1,
    linesRemoved: 1,
    diff: '@@ -1,2 +1,2 @@\n const a = 1;\n-const b = 2;\n+const b = 20;',
    diffTruncated: false,
  },
  status: 'pending',
  createdAt: '2026-11-19T02:00:00.000Z',
};

function sseResponse(frames: readonly string[]): Response {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const frame of frames) {
          controller.enqueue(encoder.encode(frame));
        }
        controller.close();
      },
    }),
    { headers: { 'content-type': 'text/event-stream' } },
  );
}

afterEach(() => {
  cleanup();
  delete window.weaveDesktop;
});

describe('Approval API client', () => {
  it('applies the snapshot and live updates from the stream', async () => {
    const controller = new AbortController();
    const snapshots: (readonly ApprovalRequest[])[] = [];
    const updates: ApprovalRequest[] = [];
    const fetchMock = vi.fn(async () =>
      sseResponse([
        `event: approval.snapshot\ndata: ${JSON.stringify({ approvals: [pendingWrite] })}\n\n`,
        `event: approval.resolved\ndata: ${JSON.stringify({ ...pendingWrite, status: 'approved' })}\n\n`,
        'event: approval.created\ndata: {"broken":true}\n\n',
      ]),
    );

    const done = subscribeApprovals(
      {
        onSnapshot: (approvals) => {
          snapshots.push(approvals);
        },
        onUpdate: (approval) => {
          updates.push(approval);
          controller.abort();
        },
      },
      { signal: controller.signal, fetch: fetchMock, retryDelayMs: 1 },
    );
    await done;

    expect(fetchMock).toHaveBeenCalledWith(
      '/approvals/stream',
      expect.objectContaining({ signal: controller.signal }),
    );
    expect(snapshots).toEqual([[pendingWrite]]);
    expect(updates).toEqual([{ ...pendingWrite, status: 'approved' }]);
  });

  it('ignores SSE comment heartbeats between frames', async () => {
    const controller = new AbortController();
    const snapshots: (readonly ApprovalRequest[])[] = [];
    const fetchMock = vi.fn(async () =>
      sseResponse([
        ': keep-alive\n\n',
        `event: approval.snapshot\ndata: ${JSON.stringify({ approvals: [pendingWrite] })}\n\n`,
        ': keep-alive\n\n',
      ]),
    );
    const done = subscribeApprovals(
      {
        onSnapshot: (approvals) => {
          snapshots.push(approvals);
          controller.abort();
        },
        onUpdate: () => undefined,
      },
      { signal: controller.signal, fetch: fetchMock, retryDelayMs: 1 },
    );
    await done;
    expect(snapshots).toEqual([[pendingWrite]]);
  });

  it('backs off exponentially up to 5 seconds and resets after a successful connection', async () => {
    vi.useFakeTimers();
    try {
      const controller = new AbortController();
      const delays: number[] = [];
      let calls = 0;
      let lastAt = Date.now();
      const fetchMock = vi.fn(async () => {
        const now = Date.now();
        if (calls > 0) delays.push(now - lastAt);
        lastAt = now;
        calls += 1;
        if (calls === 9) controller.abort();
        if (calls === 7) return sseResponse([]);
        throw new TypeError('offline');
      });
      const done = subscribeApprovals(
        { onSnapshot: () => undefined, onUpdate: () => undefined },
        { signal: controller.signal, fetch: fetchMock },
      );
      await vi.advanceTimersByTimeAsync(60_000);
      await done;
      expect(delays.slice(0, 6)).toEqual([300, 600, 1200, 2400, 4800, 5000]);
      expect(delays[6]).toBe(300);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reconnects instead of buffering without bound on an oversized frame', async () => {
    const controller = new AbortController();
    let calls = 0;
    const big = 'x'.repeat(2 * 1024 * 1024);
    const fetchMock = vi.fn(async () => {
      calls += 1;
      if (calls >= 2) controller.abort();
      return sseResponse([`event: approval.snapshot\ndata: ${big}`]);
    });
    await subscribeApprovals(
      { onSnapshot: () => undefined, onUpdate: () => undefined },
      { signal: controller.signal, fetch: fetchMock, retryDelayMs: 1 },
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('posts a decision to the desktop Server URL and validates the response', async () => {
    window.weaveDesktop = { isDesktop: true, serverUrl: 'http://127.0.0.1:46321' };
    const fetchMock = vi.fn(
      async () => new Response(JSON.stringify({ ...pendingWrite, status: 'rejected' })),
    );

    await expect(
      decideApproval('approval-1', 'reject', { reason: '不需要', fetch: fetchMock }),
    ).resolves.toMatchObject({ status: 'rejected' });
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:46321/approvals/approval-1/reject',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ reason: '不需要' }) }),
    );
  });

  it('surfaces Server error codes', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ error: { code: 'approval-already-resolved', message: '已处理' } }),
          { status: 409 },
        ),
    );

    await expect(
      decideApproval('approval-1', 'approve', { fetch: fetchMock }),
    ).rejects.toMatchObject({ code: 'approval-already-resolved' });
  });

  it('reads only the redacted write_file summary', () => {
    expect(readWriteFileSummary(pendingWrite)).toEqual({
      path: 'notes.md',
      bytes: 12,
      overwrite: true,
    });
    expect(readWriteFileSummary({ ...pendingWrite, operation: 'other' })).toBeUndefined();
  });

  it('reads command and edit summaries only for their own operations', () => {
    expect(readCommandSummary(pendingCommand)).toEqual({
      command: longCommand,
      cwd: 'packages/app',
      timeoutMs: 120_000,
    });
    expect(readCommandSummary({ ...pendingCommand, operation: 'other' })).toBeUndefined();
    expect(readCommandSummary({ ...pendingCommand, inputSummary: { command: 1 } })).toBeUndefined();
    expect(readEditFileSummary(pendingEdit)).toMatchObject({
      path: 'src/app.ts',
      linesAdded: 1,
      diffTruncated: false,
    });
    expect(readEditFileSummary(pendingWrite)).toBeUndefined();
  });
});

describe('ApprovalPanel', () => {
  it('renders nothing without pending approvals', () => {
    const { container } = render(<ApprovalPanel pending={[]} onDecide={vi.fn()} />);
    expect(container.innerHTML).toBe('');
  });

  it('opens the exact tool call through its callback', () => {
    const onInspectToolCall = vi.fn();
    const approval: ApprovalRequest = {
      ...pendingWrite,
      toolCallId: 'mcp-call-2',
      toolName: 'mcp_docs_search_1234567890abcdef',
      operation: 'mcp.call_tool',
      summary: '调用 docs search',
      inputSummary: { serverId: 'docs', argumentBytes: 24, fields: ['query'] },
    };
    render(
      <ApprovalPanel
        pending={[approval]}
        onDecide={vi.fn()}
        onInspectToolCall={onInspectToolCall}
      />,
    );

    const card = screen.getByRole('article', { name: '待审批：调用 docs search' });
    fireEvent.click(within(card).getByRole('button', { name: '查看参数' }));
    expect(onInspectToolCall).toHaveBeenCalledWith('mcp-call-2');
  });

  it('shows the write summary and forwards approve and reject', async () => {
    const onDecide = vi.fn(async () => undefined);
    render(<ApprovalPanel pending={[pendingWrite]} onDecide={onDecide} />);

    expect(screen.getByText('Agent 请求写入文件')).toBeTruthy();
    expect(screen.getByText('notes.md')).toBeTruthy();
    expect(screen.getByText('覆盖已有文件')).toBeTruthy();
    expect(screen.getByText('高风险')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '同意写入' }));
    await waitFor(() => expect(onDecide).toHaveBeenCalledWith('approval-1', 'approve'));
    expect((screen.getByRole('button', { name: '拒绝' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('explains the difference between rejecting and cancelling', () => {
    render(<ApprovalPanel pending={[pendingWrite]} onDecide={vi.fn(async () => undefined)} />);

    expect(screen.getByText(/拒绝：不执行这一步，Agent 会换一种做法继续/)).toBeTruthy();
    expect(screen.getByText(/取消：.*停止.*结束整个回合/)).toBeTruthy();
  });

  it('forwards a rejection', async () => {
    const onDecide = vi.fn(async () => undefined);
    render(<ApprovalPanel pending={[pendingWrite]} onDecide={onDecide} />);

    fireEvent.click(screen.getByRole('button', { name: '拒绝' }));
    await waitFor(() => expect(onDecide).toHaveBeenCalledWith('approval-1', 'reject'));
  });

  it('shows a decision error and lets the user retry', async () => {
    const onDecide = vi.fn(async () => {
      throw new Error('已处理');
    });
    render(<ApprovalPanel pending={[pendingWrite]} onDecide={onDecide} />);

    fireEvent.click(screen.getByRole('button', { name: '同意写入' }));

    expect(await screen.findByRole('alert')).toBeTruthy();
    expect((screen.getByRole('button', { name: '同意写入' }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it('expands a command approval to show the full command, folder and timeout', () => {
    render(<ApprovalPanel pending={[pendingCommand]} onDecide={vi.fn()} />);
    const toggle = screen.getByRole('button', { name: '展开' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(document.querySelector('.approval-card-content')).toBeNull();

    fireEvent.click(toggle);

    const collapse = screen.getByRole('button', { name: '收起' });
    expect(collapse.getAttribute('aria-expanded')).toBe('true');
    const content = document.getElementById(collapse.getAttribute('aria-controls') ?? '');
    expect(content?.querySelector('pre.approval-code')?.textContent).toBe(longCommand);
    expect(content?.textContent).toContain('工作目录 packages/app · 超时 2 分钟');

    fireEvent.click(collapse);
    expect(screen.getByRole('button', { name: '展开' })).toBeTruthy();
    expect(document.querySelector('.approval-card-content')).toBeNull();
  });

  it('shows the files, message and hook warning of a git commit approval', () => {
    const commit: ApprovalRequest = {
      approvalId: 'approval-git-1',
      toolCallId: 'call-git-1',
      toolName: 'git_commit',
      operation: 'git.commit',
      summary: '提交 2 个文件：修复登录',
      risk: 'high',
      inputSummary: {
        message: '修复登录\n\n补充说明',
        branch: 'main',
        allChanges: false,
        files: [
          { path: 'src/login.ts', status: '.M' },
          { path: 'src/new.ts', status: '??' },
        ],
        fileCount: 2,
        filesTruncated: false,
        runsHooks: true,
      },
      status: 'pending',
      createdAt: '2026-11-30T02:00:00.000Z',
    };
    expect(readGitCommitSummary(commit)).toMatchObject({ branch: 'main', fileCount: 2 });
    expect(readGitBranchSummary(commit)).toBeUndefined();

    render(<ApprovalPanel pending={[commit]} onDecide={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: '展开' }));

    const content = document.querySelector('.approval-card-content');
    expect(content?.querySelector('pre.approval-code')?.textContent).toBe('修复登录\n\n补充说明');
    expect(content?.textContent).toContain('只提交下列路径');
    expect(content?.textContent).toContain('src/login.ts');
    expect(content?.textContent).toContain('src/new.ts');
    expect(content?.textContent).toContain('Git 钩子');
  });

  it('shows the branch of a git branch approval', () => {
    const branch: ApprovalRequest = {
      approvalId: 'approval-git-2',
      toolCallId: 'call-git-2',
      toolName: 'git_create_branch',
      operation: 'git.create_branch',
      summary: '新建并切换到分支：feat/login',
      risk: 'high',
      inputSummary: { name: 'feat/login', fromBranch: 'main', runsHooks: true },
      status: 'pending',
      createdAt: '2026-11-30T02:00:00.000Z',
    };
    expect(readGitBranchSummary(branch)).toEqual({
      name: 'feat/login',
      fromBranch: 'main',
      action: 'create',
    });

    render(<ApprovalPanel pending={[branch]} onDecide={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: '展开' }));

    const content = document.querySelector('.approval-card-content');
    expect(content?.textContent).toContain('feat/login');
    expect(content?.textContent).toContain('新建并切换到');
  });

  it('shows the declared risk, reason and why a command asks', () => {
    const declared: ApprovalRequest = {
      ...pendingCommand,
      inputSummary: {
        command: 'rm -rf dist',
        cwd: '.',
        timeoutMs: 120_000,
        risk: 'low',
        riskReason: '只清理构建产物',
        askReason: 'denylist',
      },
    };
    render(<ApprovalPanel pending={[declared]} onDecide={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: '展开' }));

    const text = document.querySelector('.approval-card-content')?.textContent ?? '';
    expect(text).toContain('模型声明风险：低（只清理构建产物）');
    expect(text).toContain('询问原因：命中危险命令名单');
  });

  it('shows why a write or edit of a sensitive file asks', () => {
    const sensitiveEdit: ApprovalRequest = {
      ...pendingEdit,
      inputSummary: { ...(pendingEdit.inputSummary as object), askReason: 'sensitive-path' },
    };
    const sensitiveWrite: ApprovalRequest = {
      ...pendingWrite,
      approvalId: 'approval-5',
      toolCallId: 'call-5',
      inputSummary: {
        path: '.husky/pre-commit',
        bytes: 10,
        overwrite: false,
        askReason: 'sensitive-path',
      },
    };
    render(<ApprovalPanel pending={[sensitiveEdit, sensitiveWrite]} onDecide={vi.fn()} />);
    for (const button of screen.getAllByRole('button', { name: '展开' })) {
      fireEvent.click(button);
    }

    expect(screen.getAllByText('询问原因：写入敏感文件（会影响命令执行、CI 或密钥）')).toHaveLength(
      2,
    );
  });

  it('shows the diff of an edit with added and removed lines marked', () => {
    render(<ApprovalPanel pending={[pendingEdit]} onDecide={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: '展开' }));

    expect(screen.getByText('@@ -1,2 +1,2 @@').className).toContain('approval-diff-hunk');
    expect(screen.getByText('-const b = 2;').className).toContain('approval-diff-removed');
    expect(screen.getByText('+const b = 20;').className).toContain('approval-diff-added');
    expect(screen.getByText(/替换 1 处 · 新增 1 行，删除 1 行/)).toBeTruthy();
  });

  it('lists write details and shows the summary of other tools as JSON', () => {
    const overwrite: ApprovalRequest = {
      ...pendingWrite,
      inputSummary: {
        path: 'notes.md',
        bytes: 12,
        lines: 1,
        overwrite: true,
        previousBytes: 2048,
        previousLines: 80,
        createdDirectories: [],
      },
    };
    const pluginApproval: ApprovalRequest = {
      ...pendingWrite,
      approvalId: 'approval-4',
      toolCallId: 'call-4',
      toolName: 'deploy',
      operation: 'plugin.deploy',
      summary: '部署到预发环境',
      inputSummary: { target: 'staging' },
    };
    render(<ApprovalPanel pending={[overwrite, pluginApproval]} onDecide={vi.fn()} />);
    const [writeToggle, pluginToggle] = screen.getAllByRole('button', { name: '展开' });

    fireEvent.click(writeToggle!);
    expect(screen.getByText('新内容 12 B，1 行')).toBeTruthy();
    expect(screen.getByText('覆盖前 2.0 KB，80 行')).toBeTruthy();

    fireEvent.click(pluginToggle!);
    expect(screen.getByText(/"target": "staging"/)).toBeTruthy();
  });

  it('shows no toggle when the summary has nothing more to show', () => {
    render(
      <ApprovalPanel
        pending={[
          { ...pendingWrite, operation: 'plugin.noop', toolName: 'noop', inputSummary: {} },
        ]}
        onDecide={vi.fn()}
      />,
    );

    expect(screen.queryByRole('button', { name: '展开' })).toBeNull();
  });
});
