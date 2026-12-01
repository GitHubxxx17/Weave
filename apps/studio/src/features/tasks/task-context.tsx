import { createContext, useContext } from 'react';
import type { AgentTaskResultPointer, AgentTaskView } from './task-types.js';

/** 当前根会话的子任务快照与操作，供对话卡片、标题栏标记和右侧面板共用同一份实时数据。 */
export interface AgentTasksContextValue {
  readonly tasks: readonly AgentTaskView[];
  readonly totalCount: number | undefined;
  readonly pending: ReadonlySet<string>;
  readonly error: string | undefined;
  readonly reconnecting: boolean;
  readonly hasMore: boolean;
  readonly loadingPage: boolean;
  readonly loadMore: () => void;
  readonly stop: (taskId?: string) => void;
  /** 打开子会话；带 `result` 时定位到最终答复。 */
  readonly openChild: (task: AgentTaskView, result?: AgentTaskResultPointer) => void;
  /** 打开右侧“子任务”页，并定位到 `taskId`。 */
  readonly openPanel: (taskId?: string) => void;
}

export const AgentTasksContext = createContext<AgentTasksContextValue | null>(null);

export function useAgentTasksContext(): AgentTasksContextValue | null {
  return useContext(AgentTasksContext);
}
