import { useEffect, useRef, useState, type ReactElement } from 'react';
import {
  CheckCircle2,
  ChevronRight,
  CircleAlert,
  Clock,
  LoaderCircle,
  Square,
  StopCircle,
} from 'lucide-react';
import type { AgentTaskResultPointer, AgentTaskView } from './task-types.js';
import { TaskChangesSection } from './task-changes.js';
import { stopAllTasksKey } from './use-agent-tasks.js';
import { useAgentTasksContext } from './task-context.js';
import { useTaskFocus, type TaskFocus } from './task-focus.js';
import {
  accessLabel,
  groupTasksByTurn,
  isSettledTask,
  permissionLabels,
  reasonLabels,
  statusLabel,
} from './task-summary.js';
import './task-panel.css';

export { isSettledTask };

const focusWindowMs = 3_000;

function elapsed(acceptedAt: string, now: number, settledAt?: string): string {
  const end = settledAt === undefined ? now : Date.parse(settledAt);
  const seconds = Math.max(0, Math.floor((end - Date.parse(acceptedAt)) / 1000));
  return seconds < 60 ? `${seconds} 秒` : `${Math.floor(seconds / 60)} 分钟`;
}

function dispatchTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '时间未知';
  return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
}

export interface AgentTaskPanelProps {
  readonly tasks: readonly AgentTaskView[];
  readonly pending: ReadonlySet<string>;
  readonly onOpen: (task: AgentTaskView, result?: AgentTaskResultPointer) => void;
  readonly onStop: (taskId?: string) => void;
  readonly onLoadMore?: () => void;
  readonly hasMore?: boolean;
  readonly loadingPage?: boolean;
  readonly totalCount?: number | undefined;
  readonly error?: string | undefined;
  /** 需要定位并短暂高亮的任务。 */
  readonly focus?: TaskFocus | undefined;
}

export function AgentTaskPanel({
  tasks,
  pending,
  onOpen,
  onStop,
  onLoadMore,
  hasMore,
  loadingPage,
  totalCount = tasks.length,
  error,
  focus,
}: AgentTaskPanelProps): ReactElement {
  const [now, setNow] = useState(Date.now);
  const [highlight, setHighlight] = useState<string | undefined>();
  const root = useRef<HTMLElement>(null);
  const handledFocus = useRef(0);
  const hasLiveTasks = tasks.some((task) => !isSettledTask(task));
  useEffect(() => {
    if (!hasLiveTasks) return;
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [hasLiveTasks]);
  const focusNonce = focus?.nonce ?? 0;
  const focusTaskId = focus?.taskId;
  const focusAt = focus?.at ?? 0;
  const taskCount = tasks.length;
  useEffect(() => {
    if (focusNonce === 0 || focusNonce === handledFocus.current) return;
    // 面板重新挂载时不重放很久以前的定位请求。
    if (Date.now() - focusAt > focusWindowMs) {
      handledFocus.current = focusNonce;
      return;
    }
    if (focusTaskId === undefined) {
      handledFocus.current = focusNonce;
      return;
    }
    const target = [...(root.current?.querySelectorAll<HTMLElement>('[data-task-id]') ?? [])].find(
      (element) => element.dataset.taskId === focusTaskId,
    );
    // 任务快照还没到时保持未处理，等 tasks 更新后再定位。
    if (target === undefined) return;
    handledFocus.current = focusNonce;
    setHighlight(focusTaskId);
    requestAnimationFrame(() => target.scrollIntoView?.({ block: 'nearest' }));
  }, [focusNonce, focusTaskId, focusAt, taskCount]);
  useEffect(() => {
    if (highlight === undefined) return;
    const timer = setTimeout(() => setHighlight(undefined), 2_000);
    return () => clearTimeout(timer);
  }, [highlight]);
  const groups = groupTasksByTurn(tasks);
  return (
    <section className="task-panel" aria-label="子任务列表" ref={root}>
      {error === undefined ? null : (
        <p className="task-panel-error" role="alert">
          {error}
        </p>
      )}
      {tasks.length === 0 ? (
        <p className="task-empty">当前会话还没有子任务。主 Agent 派发子任务后会显示在这里。</p>
      ) : (
        groups.map((group) => (
          <section className="task-group" key={group.turnId} aria-label="一轮派发的子任务">
            <h3 className="task-group-heading">
              {dispatchTime(group.dispatchedAt)} 派发 · {group.tasks.length} 个子任务
            </h3>
            <ul className="task-list">
              {group.tasks.map((task) => {
                const terminal = isSettledTask(task);
                const stopping = pending.has(task.taskId) || task.status === 'cancelling';
                return (
                  <li
                    className={`task-item task-item-${task.status}${
                      highlight === task.taskId ? ' task-item-focused' : ''
                    }`}
                    key={task.taskId}
                    data-task-id={task.taskId}
                  >
                    <div className="task-item-marker" aria-hidden="true">
                      {terminal ? (
                        <CheckCircle2 />
                      ) : task.status === 'queued' ? (
                        <Clock />
                      ) : (
                        <LoaderCircle className={task.status === 'running' ? 'task-spin' : ''} />
                      )}
                    </div>
                    <div className="task-item-body">
                      <div className="task-item-heading">
                        <button
                          className="task-item-title"
                          type="button"
                          onClick={() => onOpen(task)}
                          aria-label={`打开子会话：${task.title}`}
                        >
                          {task.title}
                          <ChevronRight aria-hidden="true" />
                        </button>
                        <span className="task-item-status">{statusLabel(task)}</span>
                      </div>
                      <div className="task-item-meta">
                        <span>{accessLabel(task)}</span>
                        <span>权限：{permissionLabels[task.permissionMode]}</span>
                        {task.status === 'queued' ? null : (
                          <span>{elapsed(task.acceptedAt, now, task.settledAt)}</span>
                        )}
                        {task.pendingApprovalCount > 0 ? (
                          <strong>待审批 {task.pendingApprovalCount}</strong>
                        ) : null}
                      </div>
                      {task.preview === '' ? null : (
                        <p className="task-item-preview">
                          {task.preview}
                          {task.previewTruncated ? ' …' : ''}
                        </p>
                      )}
                      {task.isolation === 'worktree' ? (
                        <p className="task-item-note" role="note">
                          <CircleAlert aria-hidden="true" />
                          在独立 Git worktree 中工作，从启动时的 HEAD 开始，不含项目里未提交的改动
                        </p>
                      ) : null}
                      {task.permissionMode === 'yolo' ? (
                        <p className="task-item-note task-item-warning" role="note">
                          <CircleAlert aria-hidden="true" />
                          完全访问：该子任务继承父回合权限，
                          {task.access === 'workspace' ? '写入和命令都不经审批' : '操作不经审批'}
                        </p>
                      ) : null}
                      {task.reason === undefined ? null : (
                        <p className="task-item-note">
                          <CircleAlert aria-hidden="true" />
                          {reasonLabels[task.reason]}
                        </p>
                      )}
                      {terminal && task.resultKind === 'none' ? (
                        <p className="task-item-note">没有答复文本</p>
                      ) : null}
                      {task.resultKind !== 'none' && task.result !== undefined ? (
                        <button
                          className="task-item-result"
                          type="button"
                          onClick={() => onOpen(task, task.result)}
                          aria-label={`查看全文：${task.title}`}
                        >
                          {task.resultKind === 'final-answer' ? '查看最终答复' : '部分输出'}
                        </button>
                      ) : null}
                      {terminal && task.isolation === 'worktree' ? (
                        <TaskChangesSection
                          rootSessionId={task.rootSessionId}
                          taskId={task.taskId}
                          title={task.title}
                        />
                      ) : null}
                    </div>
                    {terminal ? null : (
                      <button
                        className="task-stop-button"
                        type="button"
                        disabled={stopping}
                        onClick={() => onStop(task.taskId)}
                        aria-label={`停止任务：${task.title}`}
                        title="停止任务"
                      >
                        {stopping ? <LoaderCircle className="task-spin" /> : <Square />}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        ))
      )}
      {hasMore === true ? (
        <button
          className="task-load-more"
          type="button"
          disabled={loadingPage}
          onClick={onLoadMore}
        >
          {loadingPage ? '正在加载…' : `加载更多（${tasks.length}/${totalCount}）`}
        </button>
      ) : null}
      {tasks.some((task) => !isSettledTask(task)) ? (
        <button
          className="task-stop-all"
          type="button"
          disabled={pending.has(stopAllTasksKey)}
          onClick={() => onStop()}
        >
          <StopCircle aria-hidden="true" />
          停止全部子任务
        </button>
      ) : null}
    </section>
  );
}

/** 右侧面板里的“子任务”页：读取根会话的实时任务快照。 */
export function TasksPanel(): ReactElement {
  const context = useAgentTasksContext();
  const focus = useTaskFocus();
  if (context === null) return <p className="task-empty task-panel">当前会话还没有子任务。</p>;
  return (
    <AgentTaskPanel
      tasks={context.tasks}
      pending={context.pending}
      totalCount={context.totalCount}
      loadingPage={context.loadingPage}
      hasMore={context.hasMore}
      onLoadMore={context.loadMore}
      onStop={context.stop}
      onOpen={context.openChild}
      error={context.error ?? (context.reconnecting ? '正在重连…' : undefined)}
      focus={focus}
    />
  );
}
