import { describe, expect, it } from 'vitest';
import {
  agentToolSummary,
  countBuckets,
  groupTasksByTurn,
  headerBadgeText,
  resultSnippet,
  statusLabel,
  summaryText,
  taskBucket,
  tasksOfTurn,
} from '../src/features/tasks/task-summary.js';
import type { AgentTaskView } from '../src/features/tasks/task-types.js';

let counter = 0;
function make(overrides: Partial<AgentTaskView> = {}): AgentTaskView {
  counter += 1;
  return {
    taskId: `00000000-0000-4000-8000-${String(counter).padStart(12, '0')}`,
    rootSessionId: 'root',
    parentSessionId: 'root',
    parentTurnId: 'turn-1',
    childSessionId: `10000000-0000-4000-8000-${String(counter).padStart(12, '0')}`,
    childExecutionId: `20000000-0000-4000-8000-${String(counter).padStart(12, '0')}`,
    childTurnId: `30000000-0000-4000-8000-${String(counter).padStart(12, '0')}`,
    title: `任务 ${counter}`,
    access: 'read-only',
    permissionMode: 'ask',
    acceptedAt: `2026-11-30T00:00:${String(counter).padStart(2, '0')}.000Z`,
    status: 'running',
    resultKind: 'none',
    preview: '',
    previewTruncated: false,
    pendingApprovalIds: [],
    pendingApprovalCount: 0,
    ...overrides,
  };
}

describe('子任务汇总', () => {
  it('按状态分类，待审批优先于运行中', () => {
    expect(taskBucket(make({ status: 'running' }))).toBe('running');
    expect(taskBucket(make({ status: 'blocked', pendingApprovalCount: 1 }))).toBe('approval');
    expect(taskBucket(make({ status: 'queued' }))).toBe('queued');
    expect(taskBucket(make({ status: 'interrupted', reason: 'child-interrupted' }))).toBe(
      'interrupted',
    );
  });

  it('汇总行只列出数量大于 0 的类别', () => {
    const tasks = [
      make(),
      make(),
      make({ status: 'preparing' }),
      make({ status: 'queued', queuePosition: 1 }),
      make({ status: 'completed' }),
      make({ status: 'completed' }),
    ];
    expect(summaryText(tasks)).toBe('子任务 · 3 个并行中 · 2 个已完成 · 1 个排队中');
    expect(countBuckets(tasks).failed).toBe(0);
  });

  it('失败、已停止、已中断和待审批也会列出', () => {
    const tasks = [
      make({ status: 'failed', reason: 'child-failed' }),
      make({ status: 'cancelled', reason: 'task-cancelled' }),
      make({ status: 'interrupted', reason: 'child-interrupted' }),
      make({ status: 'blocked', pendingApprovalCount: 2 }),
    ];
    expect(summaryText(tasks)).toBe(
      '子任务 · 1 个并行中（其中 1 个待审批） · 1 个失败 · 1 个已中断 · 1 个已停止',
    );
  });

  it('等待审批的任务计入并行中', () => {
    const tasks = [
      make({ status: 'blocked', pendingApprovalCount: 1 }),
      make({ status: 'blocked', pendingApprovalCount: 2 }),
      make({ status: 'completed' }),
      make({ status: 'completed' }),
    ];
    expect(summaryText(tasks)).toBe('子任务 · 2 个并行中（其中 2 个待审批） · 2 个已完成');
    expect(summaryText([make(), make({ status: 'blocked', pendingApprovalCount: 1 })])).toBe(
      '子任务 · 2 个并行中（其中 1 个待审批）',
    );
    expect(
      summaryText([
        make({ status: 'queued' }),
        make({ status: 'blocked', pendingApprovalCount: 1 }),
      ]),
    ).toBe('子任务 · 1 个并行中（其中 1 个待审批） · 1 个排队中');
  });

  it('排队中的任务显示队列位置', () => {
    expect(statusLabel(make({ status: 'queued', queuePosition: 3 }))).toBe('排队中（第 3 位）');
    expect(statusLabel(make({ status: 'queued' }))).toBe('排队中');
  });

  it('结果摘要压成一行并截断', () => {
    expect(resultSnippet(make({ preview: '第一行\n\n第二行' }))).toBe('第一行 第二行');
    expect(resultSnippet(make({ preview: 'a'.repeat(200) }), 10)).toBe(`${'a'.repeat(10)}…`);
  });

  it('只取某个会话某一轮派发的任务，并按派发时间排序', () => {
    const late = make({ acceptedAt: '2026-11-30T01:00:00.000Z' });
    const early = make({ acceptedAt: '2026-11-30T00:30:00.000Z' });
    const other = make({ parentTurnId: 'turn-2' });
    const foreign = make({ parentSessionId: 'elsewhere' });
    expect(tasksOfTurn([late, other, early, foreign], 'root', 'turn-1')).toEqual([early, late]);
  });

  it('右侧面板按派发回合分组，最新的回合在前', () => {
    const a1 = make({ parentTurnId: 'a', acceptedAt: '2026-11-30T00:00:01.000Z' });
    const b1 = make({ parentTurnId: 'b', acceptedAt: '2026-11-30T00:10:00.000Z' });
    const a2 = make({ parentTurnId: 'a', acceptedAt: '2026-11-30T00:00:02.000Z' });
    const groups = groupTasksByTurn([a1, b1, a2]);
    expect(groups.map((group) => group.turnId)).toEqual(['b', 'a']);
    expect(groups[1]?.tasks).toEqual([a1, a2]);
  });

  it('标题栏标记只在有运行或排队中的任务时出现', () => {
    expect(headerBadgeText([make({ status: 'completed' })])).toBeUndefined();
    expect(headerBadgeText([make(), make({ status: 'preparing' })])).toBe('2 个子任务并行中');
    expect(headerBadgeText([make({ status: 'blocked', pendingApprovalCount: 1 })])).toBe(
      '1 个子任务并行中（其中 1 个待审批）',
    );
    expect(headerBadgeText([make({ status: 'queued' })])).toBe('1 个子任务排队中');
    expect(headerBadgeText([make(), make({ status: 'queued' })])).toBe(
      '1 个子任务并行中 · 1 个排队中',
    );
  });

  it('agent_status、agent_wait、agent_cancel 显示一行说明，其它工具不处理', () => {
    expect(agentToolSummary('agent_wait', { taskIds: ['a', 'b'] })).toBe('等待 2 个子任务结果');
    expect(agentToolSummary('agent_status', { taskIds: ['a'] })).toBe('查看 1 个子任务状态');
    expect(agentToolSummary('agent_status', { limit: 16 })).toBe('查看子任务列表');
    expect(agentToolSummary('agent_cancel', { taskIds: ['a', 'b', 'c'] })).toBe('停止 3 个子任务');
    expect(agentToolSummary('agent_spawn', { title: '检查变更' })).toBe('派发子任务：检查变更');
    expect(agentToolSummary('read_file', { path: 'a' })).toBeUndefined();
  });
});
