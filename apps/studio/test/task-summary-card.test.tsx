// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToolStep } from '../src/features/conversation/tool-step.js';
import { onOpenPanelRequest, requestOpenPanel } from '../src/features/panel/panel-open-request.js';
import {
  AgentTasksContext,
  type AgentTasksContextValue,
} from '../src/features/tasks/task-context.js';
import { focusTask } from '../src/features/tasks/task-focus.js';
import { TaskHeaderBadge } from '../src/features/tasks/task-header-badge.js';
import { TasksPanel } from '../src/features/tasks/task-panel.js';
import { TurnTaskCard } from '../src/features/tasks/task-summary-card.js';
import type { AgentTaskView } from '../src/features/tasks/task-types.js';

afterEach(cleanup);

let counter = 0;
function make(overrides: Partial<AgentTaskView> = {}): AgentTaskView {
  counter += 1;
  const id = String(counter).padStart(12, '0');
  return {
    taskId: `00000000-0000-4000-8000-${id}`,
    rootSessionId: 'root',
    parentSessionId: 'root',
    parentTurnId: 'turn-1',
    childSessionId: `10000000-0000-4000-8000-${id}`,
    childExecutionId: `20000000-0000-4000-8000-${id}`,
    childTurnId: `30000000-0000-4000-8000-${id}`,
    title: `任务${counter}`,
    access: 'read-only',
    permissionMode: 'ask',
    acceptedAt: `2026-11-30T00:00:${String(counter % 60).padStart(2, '0')}.000Z`,
    status: 'running',
    resultKind: 'none',
    preview: '',
    previewTruncated: false,
    pendingApprovalIds: [],
    pendingApprovalCount: 0,
    ...overrides,
  };
}

function context(
  tasks: readonly AgentTaskView[],
  overrides: Partial<AgentTasksContextValue> = {},
): AgentTasksContextValue {
  return {
    tasks,
    totalCount: tasks.length,
    pending: new Set<string>(),
    error: undefined,
    reconnecting: false,
    hasMore: false,
    loadingPage: false,
    loadMore: vi.fn(),
    stop: vi.fn(),
    openChild: vi.fn(),
    openPanel: vi.fn(),
    ...overrides,
  };
}

function withTasks(value: AgentTasksContextValue, children: React.ReactNode) {
  return <AgentTasksContext.Provider value={value}>{children}</AgentTasksContext.Provider>;
}

describe('对话内汇总卡片', () => {
  const tasks = [
    make({ title: '读取配置' }),
    make({ title: '改写文档', access: 'workspace' }),
    make({ title: '独立修复', access: 'workspace', isolation: 'worktree' }),
    make({ title: '等待中', status: 'queued', queuePosition: 2 }),
    make({
      title: '已跑完',
      status: 'completed',
      resultKind: 'final-answer',
      preview: '一共修改了三个文件',
      result: {
        sessionId: '10000000-0000-4000-8000-000000000099',
        executionId: '20000000-0000-4000-8000-000000000099',
        turnId: '30000000-0000-4000-8000-000000000099',
        messageId: 'm',
        terminalSequence: 3,
      },
      settledAt: '2026-11-30T00:05:00.000Z',
    }),
  ];

  it('同一轮派发的全部任务只显示一张卡片，并列出汇总与每行状态', () => {
    render(withTasks(context(tasks), <TurnTaskCard sessionId="root" turnId="turn-1" />));
    expect(screen.getAllByLabelText('子任务汇总')).toHaveLength(1);
    expect(screen.getByText('子任务 · 3 个并行中 · 1 个已完成 · 1 个排队中')).toBeTruthy();
    expect(screen.getByText('排队中（第 2 位）')).toBeTruthy();
    expect(screen.getAllByText('只读')).toHaveLength(3);
    expect(screen.getByText('可写')).toBeTruthy();
    expect(screen.getByText('独立 worktree')).toBeTruthy();
    expect(screen.getByText('一共修改了三个文件')).toBeTruthy();
  });

  it('失败、已停止和待审批的任务也显示在卡片里', () => {
    const mixed = [
      make({ status: 'failed', reason: 'child-failed' }),
      make({ status: 'cancelled', reason: 'task-cancelled' }),
      make({ status: 'blocked', pendingApprovalCount: 1, pendingApprovalIds: ['a'] }),
    ];
    render(withTasks(context(mixed), <TurnTaskCard sessionId="root" turnId="turn-1" />));
    expect(
      screen.getByText('子任务 · 1 个并行中（其中 1 个待审批） · 1 个失败 · 1 个已停止'),
    ).toBeTruthy();
    expect(screen.getByText('子任务运行失败')).toBeTruthy();
    expect(screen.getByText(/待审批 1/)).toBeTruthy();
  });

  it('没有本轮任务时不渲染，其它回合和其它会话的任务不会混入', () => {
    const { container } = render(
      withTasks(
        context([make({ parentTurnId: 'turn-9' }), make({ parentSessionId: 'other' })]),
        <TurnTaskCard sessionId="root" turnId="turn-1" />,
      ),
    );
    expect(container.textContent).toBe('');
    cleanup();
    const outside = render(<TurnTaskCard sessionId="root" turnId="turn-1" />);
    expect(outside.container.textContent).toBe('');
  });

  it('任务快照更新后卡片实时变化', () => {
    const running = make({ title: '实时任务' });
    const view = render(
      withTasks(context([running]), <TurnTaskCard sessionId="root" turnId="turn-1" />),
    );
    expect(screen.getByText('子任务 · 1 个并行中')).toBeTruthy();
    view.rerender(
      withTasks(
        context([{ ...running, status: 'completed', settledAt: '2026-11-30T00:01:00.000Z' }]),
        <TurnTaskCard sessionId="root" turnId="turn-1" />,
      ),
    );
    expect(screen.getByText('子任务 · 1 个已完成')).toBeTruthy();
  });

  it('点击汇总行定位到本轮第一个任务，点击某一行定位到该任务', () => {
    const value = context(tasks);
    render(withTasks(value, <TurnTaskCard sessionId="root" turnId="turn-1" />));
    fireEvent.click(screen.getByText(/子任务 · 3 个并行中/));
    expect(value.openPanel).toHaveBeenLastCalledWith(tasks[0]!.taskId);
    fireEvent.click(screen.getByText('改写文档'));
    expect(value.openPanel).toHaveBeenLastCalledWith(tasks[1]!.taskId);
  });
});

describe('标题栏标记', () => {
  it('有运行中的子任务时显示，点击打开右侧面板', () => {
    const value = context([make({ status: 'blocked', pendingApprovalCount: 1 })]);
    render(withTasks(value, <TaskHeaderBadge />));
    fireEvent.click(screen.getByRole('button', { name: '1 个子任务并行中（其中 1 个待审批）' }));
    expect(value.openPanel).toHaveBeenCalledWith();
  });

  it('子任务全部结束或没有子任务时不显示', () => {
    const { container, rerender } = render(
      withTasks(context([make({ status: 'completed' })]), <TaskHeaderBadge />),
    );
    expect(container.textContent).toBe('');
    rerender(withTasks(context([make({ status: 'queued' })]), <TaskHeaderBadge />));
    expect(screen.getByRole('button', { name: '1 个子任务排队中' })).toBeTruthy();
    rerender(<TaskHeaderBadge />);
    expect(container.textContent).toBe('');
  });
});

describe('右侧“子任务”页', () => {
  it('按派发回合分组并提供停止、打开子会话和结果入口', () => {
    const newer = make({
      parentTurnId: 'turn-2',
      title: '新一轮',
      acceptedAt: '2026-11-30T01:00:00.000Z',
    });
    const older = make({ title: '旧一轮', acceptedAt: '2026-11-30T00:00:00.000Z' });
    const value = context([older, newer]);
    render(withTasks(value, <TasksPanel />));
    const headings = screen.getAllByRole('heading', { level: 3 });
    expect(headings).toHaveLength(2);
    const titles = screen.getAllByRole('button', { name: /^打开子会话/ });
    expect(titles.map((button) => button.textContent)).toEqual(['新一轮', '旧一轮']);
    fireEvent.click(screen.getByRole('button', { name: '停止子任务：旧一轮' }));
    expect(value.stop).toHaveBeenCalledWith(older.taskId);
    fireEvent.click(screen.getByRole('button', { name: '打开子会话：新一轮' }));
    expect(value.openChild).toHaveBeenCalledWith(newer);
  });

  it('没有委派表单，也没有任务时给出空状态', () => {
    render(withTasks(context([]), <TasksPanel />));
    expect(screen.getByText(/还没有子任务/)).toBeTruthy();
    expect(screen.queryByLabelText('委派说明')).toBeNull();
    expect(screen.queryByRole('button', { name: '添加到会话草稿' })).toBeNull();
  });

  it('收到定位请求后高亮并滚动到对应任务', async () => {
    const scroll = vi.fn();
    const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: scroll,
    });
    try {
      const a = make({ title: '甲' });
      const b = make({ title: '乙' });
      render(withTasks(context([a, b]), <TasksPanel />));
      await act(async () => {
        focusTask(b.taskId);
        await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
      });
      const item = document.querySelector(`[data-task-id="${b.taskId}"]`);
      expect(item?.className).toContain('task-item-focused');
      expect(scroll).toHaveBeenCalled();
    } finally {
      if (original === undefined) Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
      else Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', original);
    }
  });
});

describe('面板打开请求', () => {
  it('把请求交给订阅者，取消订阅后不再收到', () => {
    const listener = vi.fn();
    const off = onOpenPanelRequest(listener);
    requestOpenPanel('tasks');
    off();
    requestOpenPanel('tasks');
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith('tasks');
  });
});

describe('工具调用的一行说明', () => {
  it('agent_wait 不再把原始 JSON 放在标题里，展开后仍能看到参数', () => {
    render(
      <ToolStep
        tool={{
          toolCallId: 'c1',
          name: 'agent_wait',
          arguments: '{"taskIds":["a","b"],"timeoutMs":30000}',
          status: 'completed',
          result: '{"tasks":[]}',
        }}
        defaultOpen
      />,
    );
    const summary = screen.getByText('等待 2 个子任务结果');
    expect(summary.textContent).not.toContain('{');
    expect(document.querySelector('[data-tool-parameters]')?.textContent).toContain('"taskIds"');
  });
});
