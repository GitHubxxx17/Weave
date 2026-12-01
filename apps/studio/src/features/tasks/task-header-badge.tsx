import { useMemo, type ReactElement } from 'react';
import { ListTree } from 'lucide-react';
import { useAgentTasksContext } from './task-context.js';
import { headerBadgeText } from './task-summary.js';
import './task-summary-card.css';

/** 标题栏小标记：有子任务在运行或排队时显示，点击打开右侧“子任务”页。 */
export function TaskHeaderBadge(): ReactElement | null {
  const context = useAgentTasksContext();
  const text = useMemo(
    () => (context === null ? undefined : headerBadgeText(context.tasks)),
    [context],
  );
  if (context === null || text === undefined) return null;
  return (
    <button
      type="button"
      className="task-header-badge"
      onClick={() => context.openPanel()}
      title="在右侧面板查看子任务"
    >
      <ListTree aria-hidden="true" />
      {text}
    </button>
  );
}
