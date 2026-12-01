import type { AgentTaskView } from './task-types.js';

export const reasonLabels: Record<NonNullable<AgentTaskView['reason']>, string> = {
  'preparation-failed': '准备任务失败',
  'preparation-interrupted': '准备任务时中断',
  'generation-unavailable': '所需运行配置已不可用',
  'agent-step-limit': '已达到步数上限',
  'child-failed': '子任务运行失败',
  'child-interrupted': '子任务运行中断',
  'task-cancelled': '已请求停止任务',
  'parent-stop': '父会话运行已停止',
  'task-deadline': '已达到执行时限',
  'workspace-changed': '项目工作区已变更',
  'generation-revoked': '运行配置已撤销',
  'ownership-lost': '任务执行权已变更',
  shutdown: '运行时已关闭',
};

export const permissionLabels: Record<AgentTaskView['permissionMode'], string> = {
  ask: '常规',
  trust: '信任',
  yolo: '完全访问',
};

export function isSettledTask(task: AgentTaskView): boolean {
  return ['completed', 'failed', 'cancelled', 'interrupted'].includes(task.status);
}

/** 汇总卡片和标题栏使用的状态分类，每个任务只落入一类。 */
export type TaskBucket =
  'running' | 'approval' | 'completed' | 'queued' | 'failed' | 'interrupted' | 'cancelled';

export function taskBucket(task: AgentTaskView): TaskBucket {
  switch (task.status) {
    case 'queued':
      return 'queued';
    case 'completed':
      return 'completed';
    case 'failed':
      return 'failed';
    case 'interrupted':
      return 'interrupted';
    case 'cancelled':
      return 'cancelled';
    default:
      return task.pendingApprovalCount > 0 ? 'approval' : 'running';
  }
}

const bucketOrder: readonly { readonly bucket: TaskBucket; readonly label: string }[] = [
  { bucket: 'running', label: '并行中' },
  { bucket: 'completed', label: '已完成' },
  { bucket: 'queued', label: '排队中' },
  { bucket: 'failed', label: '失败' },
  { bucket: 'interrupted', label: '已中断' },
  { bucket: 'cancelled', label: '已停止' },
];

export function countBuckets(tasks: readonly AgentTaskView[]): Record<TaskBucket, number> {
  const counts: Record<TaskBucket, number> = {
    running: 0,
    approval: 0,
    completed: 0,
    queued: 0,
    failed: 0,
    interrupted: 0,
    cancelled: 0,
  };
  for (const task of tasks) counts[taskBucket(task)] += 1;
  return counts;
}

/** 并行中包含等待审批的任务：它们仍在运行。 */
function parallelCount(counts: Record<TaskBucket, number>, bucket: TaskBucket): number {
  return bucket === 'running' ? counts.running + counts.approval : counts[bucket];
}

function bucketSuffix(label: string, counts: Record<TaskBucket, number>): string {
  return label === '并行中' && counts.approval > 0 ? `（其中 ${counts.approval} 个待审批）` : '';
}

/** 例如“子任务 · 3 个并行中 · 2 个已完成 · 1 个排队中”；数量为 0 的类别不显示。 */
export function summaryText(tasks: readonly AgentTaskView[]): string {
  const counts = countBuckets(tasks);
  const parts = bucketOrder
    .map(({ bucket, label }) => ({ label, count: parallelCount(counts, bucket) }))
    .filter(({ count }) => count > 0)
    .map(({ label, count }) => `${count} 个${label}${bucketSuffix(label, counts)}`);
  return ['子任务', ...parts].join(' · ');
}

export function statusLabel(task: AgentTaskView): string {
  if (task.status === 'queued')
    return task.queuePosition === undefined ? '排队中' : `排队中（第 ${task.queuePosition} 位）`;
  if (task.reason === 'agent-step-limit') return '未完成答复';
  return (
    (
      {
        preparing: '准备中',
        running: '运行中',
        cancelling: '停止中',
        blocked: '已阻塞',
        completed: '已完成',
        failed: '失败',
        cancelled: '已停止',
        interrupted: '已中断',
      } as Record<string, string>
    )[task.status] ?? task.status
  );
}

export function accessLabel(task: AgentTaskView): string {
  if (task.access === 'read-only') return '只读';
  return task.isolation === 'worktree' ? '独立 worktree' : '可写';
}

/** 取结果摘要的第一段并截断到 `limit` 个字符。 */
export function resultSnippet(task: AgentTaskView, limit = 80): string {
  const flat = task.preview.replace(/\s+/g, ' ').trim();
  if (flat === '') return '';
  const chars = Array.from(flat);
  return chars.length > limit ? `${chars.slice(0, limit).join('')}…` : flat;
}

/** 只属于某个父回合的任务，按派发时间升序，时间相同保持快照顺序。 */
export function tasksOfTurn(
  tasks: readonly AgentTaskView[],
  sessionId: string,
  turnId: string,
): AgentTaskView[] {
  return tasks
    .map((task, index) => ({ task, index }))
    .filter(({ task }) => task.parentSessionId === sessionId && task.parentTurnId === turnId)
    .sort(
      (a, b) => Date.parse(a.task.acceptedAt) - Date.parse(b.task.acceptedAt) || a.index - b.index,
    )
    .map(({ task }) => task);
}

export interface TaskTurnGroup {
  readonly turnId: string;
  readonly tasks: readonly AgentTaskView[];
  /** 本轮最早派发的任务时间。 */
  readonly dispatchedAt: string;
}

/** 按派发的回合分组，最新的回合在前；组内按派发顺序。 */
export function groupTasksByTurn(tasks: readonly AgentTaskView[]): TaskTurnGroup[] {
  const byTurn = new Map<string, AgentTaskView[]>();
  for (const task of tasks) {
    const list = byTurn.get(task.parentTurnId);
    if (list === undefined) byTurn.set(task.parentTurnId, [task]);
    else list.push(task);
  }
  return [...byTurn.entries()]
    .map(([turnId, list]) => {
      const ordered = list
        .map((task, index) => ({ task, index }))
        .sort(
          (a, b) =>
            Date.parse(a.task.acceptedAt) - Date.parse(b.task.acceptedAt) || a.index - b.index,
        )
        .map(({ task }) => task);
      return { turnId, tasks: ordered, dispatchedAt: ordered[0]!.acceptedAt };
    })
    .sort((a, b) => Date.parse(b.dispatchedAt) - Date.parse(a.dispatchedAt));
}

/** 标题栏小标记文案；没有运行或排队中的任务时返回 undefined。 */
export function headerBadgeText(tasks: readonly AgentTaskView[]): string | undefined {
  const counts = countBuckets(tasks);
  const running = counts.running + counts.approval;
  if (running + counts.queued === 0) return undefined;
  const parts: string[] = [];
  if (running > 0)
    parts.push(
      `${running} 个子任务并行中${counts.approval > 0 ? `（其中 ${counts.approval} 个待审批）` : ''}`,
    );
  if (counts.queued > 0)
    parts.push(running > 0 ? `${counts.queued} 个排队中` : `${counts.queued} 个子任务排队中`);
  return parts.join(' · ');
}

/** `agent_status` / `agent_wait` / `agent_cancel` 的一行说明，代替原始 JSON。 */
export function agentToolSummary(name: string, parsedArguments: unknown): string | undefined {
  if (name === 'agent_spawn') {
    const title =
      typeof parsedArguments === 'object' && parsedArguments !== null && 'title' in parsedArguments
        ? (parsedArguments as { title: unknown }).title
        : undefined;
    return typeof title === 'string' && title !== '' ? `派发子任务：${title}` : undefined;
  }
  if (name !== 'agent_status' && name !== 'agent_wait' && name !== 'agent_cancel') return undefined;
  const ids =
    typeof parsedArguments === 'object' && parsedArguments !== null && 'taskIds' in parsedArguments
      ? (parsedArguments as { taskIds: unknown }).taskIds
      : undefined;
  const count = Array.isArray(ids) ? ids.length : undefined;
  const target = count === undefined ? '子任务' : ` ${count} 个子任务`;
  if (name === 'agent_wait') return `等待${target}结果`;
  if (name === 'agent_cancel') return `停止${target}`;
  return count === undefined ? '查看子任务列表' : `查看${target}状态`;
}
