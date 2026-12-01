// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { AgentTaskPanel } from '../src/features/tasks/task-panel.js';
import type { AgentTaskView } from '../src/features/tasks/task-types.js';

const task: AgentTaskView = {
  taskId: '00000000-0000-4000-8000-000000000001',
  rootSessionId: 'root',
  parentSessionId: 'root',
  parentTurnId: 'parent-turn',
  childSessionId: '00000000-0000-4000-8000-000000000002',
  childExecutionId: '00000000-0000-4000-8000-000000000003',
  childTurnId: '00000000-0000-4000-8000-000000000004',
  title: '检查变更',
  access: 'read-only',
  permissionMode: 'ask',
  acceptedAt: '2026-11-23T00:00:00.000Z',
  status: 'running',
  resultKind: 'none',
  preview: '',
  previewTruncated: false,
  pendingApprovalIds: [],
  pendingApprovalCount: 1,
};

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it('updates elapsed time while a task waits and releases the clock after settlement', () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-23T00:00:05.000Z'));
  const props = { onOpen: vi.fn(), onStop: vi.fn(), pending: new Set<string>() };
  const { rerender } = render(<AgentTaskPanel {...props} tasks={[task]} />);
  expect(screen.getByText('5 秒')).toBeDefined();
  act(() => vi.advanceTimersByTime(3_000));
  expect(screen.getByText('8 秒')).toBeDefined();
  rerender(
    <AgentTaskPanel
      {...props}
      tasks={[
        {
          ...task,
          status: 'completed',
          settledAt: '2026-11-23T00:00:08.000Z',
          pendingApprovalCount: 0,
        },
      ]}
    />,
  );
  expect(vi.getTimerCount()).toBe(0);
  act(() => vi.advanceTimersByTime(10_000));
  expect(screen.getByText('8 秒')).toBeDefined();
});

it('exposes task status, scoped stop and a distinct stop-all control', () => {
  const onStop = vi.fn();
  const onOpen = vi.fn();
  render(<AgentTaskPanel tasks={[task]} onOpen={onOpen} onStop={onStop} pending={new Set()} />);
  expect(screen.getByText('待审批 1')).toBeDefined();
  fireEvent.click(screen.getByRole('button', { name: '打开子会话：检查变更' }));
  expect(onOpen).toHaveBeenCalledWith(task);
  fireEvent.click(screen.getByRole('button', { name: '停止子任务：检查变更' }));
  fireEvent.click(screen.getByRole('button', { name: '停止全部子任务' }));
  expect(onStop.mock.calls).toEqual([[task.taskId], []]);
});

it('shows each task permission mode and warns on full access', () => {
  const props = { onOpen: vi.fn(), onStop: vi.fn(), pending: new Set<string>() };
  const { rerender } = render(<AgentTaskPanel {...props} tasks={[task]} />);
  expect(screen.getByText('权限：常规')).toBeDefined();
  expect(screen.queryByRole('note')).toBeNull();

  rerender(
    <AgentTaskPanel
      {...props}
      tasks={[{ ...task, access: 'workspace', permissionMode: 'yolo' }]}
    />,
  );
  expect(screen.getByText('权限：完全访问')).toBeDefined();
  expect(screen.getByRole('note').textContent).toContain('不经审批');
});

it('shows the full-access notice once per group and only when relevant', () => {
  const props = { onOpen: vi.fn(), onStop: vi.fn(), pending: new Set<string>() };
  const yolo = { ...task, permissionMode: 'yolo' as const, access: 'workspace' as const };
  const other = {
    ...yolo,
    taskId: '00000000-0000-4000-8000-000000000011',
    title: '另一个',
  };
  const separate = {
    ...task,
    taskId: '00000000-0000-4000-8000-000000000012',
    parentTurnId: 'turn-ask',
    title: '常规任务',
  };
  render(<AgentTaskPanel {...props} tasks={[yolo, other, separate]} />);
  expect(screen.getAllByRole('note')).toHaveLength(1);
});

it('renders the worktree explanation as a muted hint, not a warning note', () => {
  const props = { onOpen: vi.fn(), onStop: vi.fn(), pending: new Set<string>() };
  const { container } = render(
    <AgentTaskPanel {...props} tasks={[{ ...task, access: 'workspace', isolation: 'worktree' }]} />,
  );
  const hint = container.querySelector('.task-item-hint');
  expect(hint?.textContent).toContain('独立 Git worktree');
  expect(container.querySelector('.task-item-warning')).toBeNull();
  expect(screen.queryByRole('note')).toBeNull();
});

it('labels the stop button with text, and queued tasks with cancel', () => {
  const props = { onOpen: vi.fn(), onStop: vi.fn(), pending: new Set<string>() };
  render(
    <AgentTaskPanel
      {...props}
      tasks={[
        task,
        {
          ...task,
          taskId: '00000000-0000-4000-8000-000000000013',
          title: '排队的',
          status: 'queued',
        },
      ]}
    />,
  );
  expect(screen.getByRole('button', { name: '停止子任务：检查变更' }).textContent).toBe('停止');
  expect(screen.getByRole('button', { name: '取消子任务：排队的' }).textContent).toBe('取消');
});

it('labels step-limited output as partial and opens its result', () => {
  const result = {
    sessionId: task.childSessionId,
    executionId: task.childExecutionId,
    turnId: task.childTurnId,
    messageId: 'answer',
    terminalSequence: 8,
  };
  const onOpen = vi.fn();
  render(
    <AgentTaskPanel
      tasks={[
        {
          ...task,
          status: 'failed',
          reason: 'agent-step-limit',
          resultKind: 'partial',
          preview: '已检查一部分',
          previewTruncated: true,
          pendingApprovalCount: 0,
          result,
        },
      ]}
      onOpen={onOpen}
      onStop={vi.fn()}
      pending={new Set()}
    />,
  );
  expect(screen.getByText('未完成答复')).toBeDefined();
  expect(screen.getByText('部分输出')).toBeDefined();
  fireEvent.click(screen.getByRole('button', { name: '查看全文：检查变更' }));
  expect(onOpen.mock.calls[0]?.[1]).toEqual(result);
  expect(screen.queryByLabelText('委派说明')).toBeNull();
  expect(screen.queryByRole('button', { name: '添加到会话草稿' })).toBeNull();
});

it('labels a queued task with its place in line', () => {
  const props = { onOpen: vi.fn(), onStop: vi.fn(), pending: new Set<string>() };
  render(
    <AgentTaskPanel
      {...props}
      tasks={[{ ...task, status: 'queued', queuePosition: 2, pendingApprovalCount: 0 }]}
    />,
  );
  expect(screen.getByText('排队中（第 2 位）')).toBeDefined();
});
