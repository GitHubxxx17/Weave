import { memo, useMemo, type ReactElement } from 'react';
import { ChevronRight, ListTree } from 'lucide-react';
import { useAgentTasksContext } from './task-context.js';
import {
  accessLabel,
  reasonLabels,
  resultSnippet,
  statusLabel,
  summaryText,
  taskBucket,
  tasksOfTurn,
} from './task-summary.js';
import type { AgentTaskView } from './task-types.js';
import './task-summary-card.css';

function rowNote(task: AgentTaskView): string {
  if (task.status === 'completed') return resultSnippet(task);
  if (task.reason !== undefined && task.status !== 'cancelled') return reasonLabels[task.reason];
  return '';
}

/**
 * 某一轮里主 Agent 派发的全部子任务，汇总成一张卡片。
 * 数据来自根会话的实时任务快照，所以刷新页面、切换会话后仍能恢复，历史回合显示最终状态。
 */
export const TurnTaskCard = memo(function TurnTaskCard({
  sessionId,
  turnId,
}: {
  readonly sessionId: string;
  readonly turnId: string;
}): ReactElement | null {
  const context = useAgentTasksContext();
  const tasks = useMemo(
    () => (context === null ? [] : tasksOfTurn(context.tasks, sessionId, turnId)),
    [context, sessionId, turnId],
  );
  if (context === null || tasks.length === 0) return null;
  const first = tasks[0]!;
  return (
    <section className="task-card" aria-label="子任务汇总">
      <button
        type="button"
        className="task-card-summary"
        onClick={() => context.openPanel(first.taskId)}
        title="在右侧面板查看子任务"
      >
        <ListTree aria-hidden="true" />
        <span className="task-card-summary-text">{summaryText(tasks)}</span>
        <ChevronRight className="task-card-chevron" aria-hidden="true" />
      </button>
      <ul className="task-card-list">
        {tasks.map((task) => {
          const note = rowNote(task);
          return (
            <li key={task.taskId}>
              <button
                type="button"
                className={`task-card-row task-card-row-${taskBucket(task)}`}
                data-task-id={task.taskId}
                onClick={() => context.openPanel(task.taskId)}
              >
                <span className="task-card-row-main">
                  <span className="task-card-row-title" title={task.title}>
                    {task.title}
                  </span>
                  <span className="task-card-row-tag">{accessLabel(task)}</span>
                  <span className="task-card-row-status">
                    {statusLabel(task)}
                    {task.pendingApprovalCount > 0 ? ` · 待审批 ${task.pendingApprovalCount}` : ''}
                  </span>
                </span>
                {note === '' ? null : <span className="task-card-row-note">{note}</span>}
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
});
