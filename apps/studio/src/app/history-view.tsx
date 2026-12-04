import { Archive, ChevronRight, History } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react';

import { formatDuration, formatTokens } from '../features/conversation/turn-stats.js';
import type {
  HistoryChild,
  HistoryEntry,
  HistoryItem,
  HistoryRange,
  HistoryStatus,
} from '../features/history/history-types.js';
import {
  defaultHistoryFilters,
  useExecutionHistory,
  type HistoryFilters,
} from '../features/history/use-execution-history.js';
import { FormSelect } from '../features/form-select/form-select.js';
import './history-view.css';

export type HistoryViewProps = {
  readonly title: string;
  readonly description: string;
  /** Projects offered by the project filter. */
  readonly projects: readonly { readonly id: string; readonly name: string }[];
  /** Opens the session of an execution row and scrolls to its Turn. */
  readonly onOpenExecution: (entry: HistoryEntry) => void;
};

const statusLabels: Record<HistoryStatus, string> = {
  completed: '完成',
  failed: '失败',
  stopped: '已停止',
  'step-limit': '步数上限',
  running: '运行中',
  queued: '排队中',
};

/** Existing status tag colors keep their contrast checks. */
const statusTagClass: Record<HistoryStatus, string> = {
  completed: 'history-status-completed',
  failed: 'history-status-failed',
  stopped: 'history-status-called',
  'step-limit': 'history-status-executing',
  running: 'history-status-executing',
  queued: 'history-status-called',
};

const rangeLabels: Record<HistoryRange, string> = {
  today: '今天',
  '7d': '最近 7 天',
  '30d': '最近 30 天',
  all: '全部时间',
};

const statusOptions = [
  { value: '', label: '全部状态' },
  ...(Object.keys(statusLabels) as HistoryStatus[]).map((value) => ({
    value,
    label: statusLabels[value],
  })),
];
const rangeOptions = (Object.keys(rangeLabels) as HistoryRange[]).map((value) => ({
  value,
  label: rangeLabels[value],
}));

function sameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

/** 今天 / 昨天 / 11月28日 / 2025年12月1日 */
export function historyDayLabel(createdAt: string, now: Date = new Date()): string {
  const date = new Date(createdAt);
  if (Number.isNaN(date.getTime())) return '时间未知';
  if (sameDay(date, now)) return '今天';
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(date, yesterday)) return '昨天';
  return date.getFullYear() === now.getFullYear()
    ? `${date.getMonth() + 1}月${date.getDate()}日`
    : `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
}

function clockTime(createdAt: string): string {
  const date = new Date(createdAt);
  if (Number.isNaN(date.getTime())) return '--:--';
  return new Intl.DateTimeFormat('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
}

/** Splits rows (already newest first) into consecutive local-day groups. */
export function groupByDay(
  items: readonly HistoryItem[],
  now: Date = new Date(),
): readonly { readonly label: string; readonly items: readonly HistoryItem[] }[] {
  const groups: { label: string; items: HistoryItem[] }[] = [];
  for (const item of items) {
    const label = historyDayLabel(item.createdAt, now);
    const last = groups.at(-1);
    if (last?.label === label) last.items.push(item);
    else groups.push({ label, items: [item] });
  }
  return groups;
}

function Meta({ entry }: { readonly entry: HistoryEntry }): ReactElement {
  const parts: string[] = [];
  if (entry.durationMs !== undefined) parts.push(formatDuration(entry.durationMs));
  if (entry.model !== undefined) parts.push(entry.model);
  if (entry.agentId !== undefined) parts.push(`Agent ${entry.agentId}`);
  const tokens = entry.usage?.totalTokens;
  if (tokens !== undefined) parts.push(`${formatTokens(tokens)} tokens`);
  if (entry.toolCalls > 0) {
    parts.push(
      entry.failedToolCalls > 0
        ? `${entry.toolCalls} 次工具调用，${entry.failedToolCalls} 次失败`
        : `${entry.toolCalls} 次工具调用`,
    );
  }
  return <span className="history-meta">{parts.join(' · ')}</span>;
}

function ExecutionRow({
  entry,
  child,
  onOpen,
}: {
  readonly entry: HistoryEntry;
  readonly child: boolean;
  readonly onOpen: (entry: HistoryEntry) => void;
}): ReactElement {
  const label = child ? (entry as HistoryChild).title : entry.preview;
  return (
    <button
      type="button"
      className={`history-row-main${child ? ' history-row-child' : ''}`}
      aria-label={`打开会话 ${entry.sessionTitle} 的执行：${label === '' ? '无文字内容' : label}`}
      onClick={() => onOpen(entry)}
    >
      <span className="history-time">{clockTime(entry.createdAt)}</span>
      <span className="history-body">
        <span className="history-preview">{label === '' ? '（无文字内容）' : label}</span>
        <span className="history-context">
          {entry.projectName} · {entry.sessionTitle}
          {entry.sessionArchived ? (
            <span className="history-tag history-tag-archived">
              <Archive aria-hidden="true" />
              已归档
            </span>
          ) : null}
        </span>
        <Meta entry={entry} />
      </span>
      <span className={`history-tag ${statusTagClass[entry.status]}`}>
        {statusLabels[entry.status]}
      </span>
    </button>
  );
}

function HistoryRow({
  item,
  onOpen,
}: {
  readonly item: HistoryItem;
  readonly onOpen: (entry: HistoryEntry) => void;
}): ReactElement {
  const [expanded, setExpanded] = useState(false);
  return (
    <li className="history-row">
      <ExecutionRow entry={item} child={false} onOpen={onOpen} />
      {item.children.length > 0 ? (
        <>
          <button
            type="button"
            className="history-children-toggle"
            aria-expanded={expanded}
            onClick={() => setExpanded((value) => !value)}
          >
            <ChevronRight aria-hidden="true" className={expanded ? 'history-chevron-open' : ''} />
            {item.children.length} 个子任务
          </button>
          {expanded ? (
            <ul className="history-children" aria-label="子任务执行">
              {item.children.map((child) => (
                <li key={child.executionId}>
                  <ExecutionRow entry={child} child onOpen={onOpen} />
                </li>
              ))}
            </ul>
          ) : null}
        </>
      ) : null}
    </li>
  );
}

/** The "历史" page: cross-project execution timeline with filters and paging. */
export function HistoryView({
  title,
  description,
  projects,
  onOpenExecution,
}: HistoryViewProps): ReactElement {
  const [filters, setFilters] = useState<HistoryFilters>(defaultHistoryFilters);
  const history = useExecutionHistory(filters);
  const groups = useMemo(() => groupByDay(history.items), [history.items]);
  const sentinel = useRef<HTMLDivElement>(null);
  const { hasMore, loading, loadingMore, loadMore, items } = history;

  useEffect(() => {
    const node = sentinel.current;
    if (node === null || !hasMore || loading || loadingMore || history.error !== null) return;
    if (typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) loadMore();
    });
    observer.observe(node);
    return () => observer.disconnect();
    // `items.length` re-arms the observer after each page so a still-visible sentinel loads again.
  }, [hasMore, loading, loadingMore, loadMore, history.error, items.length]);

  const projectOptions = [
    { value: '', label: '全部项目' },
    ...projects.map((project) => ({ value: project.id, label: project.name })),
  ];
  const filtered = filters.projectId !== null || filters.status !== null || filters.range !== 'all';

  return (
    <>
      <header className="page-header">
        <div className="page-header-copy">
          <h2>{title}</h2>
          <p>{description}。</p>
        </div>
      </header>
      <div className="history-filters" role="group" aria-label="历史筛选">
        <FormSelect
          size="compact"
          label="项目筛选"
          value={filters.projectId ?? ''}
          placeholder="全部项目"
          options={projectOptions}
          onChange={(value) =>
            setFilters((current) => ({ ...current, projectId: value === '' ? null : value }))
          }
        />
        <FormSelect
          size="compact"
          label="状态筛选"
          value={filters.status ?? ''}
          placeholder="全部状态"
          options={statusOptions}
          onChange={(value) =>
            setFilters((current) => ({
              ...current,
              status: value === '' ? null : (value as HistoryStatus),
            }))
          }
        />
        <FormSelect
          size="compact"
          label="时间范围"
          value={filters.range}
          placeholder="全部时间"
          options={rangeOptions}
          onChange={(value) =>
            setFilters((current) => ({ ...current, range: value as HistoryRange }))
          }
        />
        {filtered ? (
          <button
            type="button"
            className="secondary-button history-filter-reset"
            onClick={() => setFilters(defaultHistoryFilters)}
          >
            清除筛选
          </button>
        ) : null}
      </div>

      {history.error !== null ? (
        <div className="history-error" role="alert">
          <span>{history.error}</span>
          <button
            type="button"
            className="secondary-button"
            onClick={history.items.length === 0 ? history.reload : history.loadMore}
          >
            重试
          </button>
        </div>
      ) : null}

      {loading ? (
        <p className="history-status" role="status">
          正在加载历史记录…
        </p>
      ) : groups.length > 0 ? (
        <div className="history-timeline" aria-label="执行记录时间线">
          {groups.map((group) => (
            <section className="history-day" key={group.label} aria-label={group.label}>
              <h3 className="history-day-heading">{group.label}</h3>
              <ul className="history-list">
                {group.items.map((item) => (
                  <HistoryRow key={item.executionId} item={item} onOpen={onOpenExecution} />
                ))}
              </ul>
            </section>
          ))}
        </div>
      ) : !hasMore && history.error === null ? (
        <div className="page-empty">
          <span className="page-empty-icon" aria-hidden="true">
            <History />
          </span>
          <strong>{filtered ? '没有符合条件的记录' : '暂无历史记录'}</strong>
          <p>
            {filtered ? '调整或清除筛选条件后再试。' : '发送消息后，运行记录会按时间显示在这里。'}
          </p>
        </div>
      ) : null}

      {hasMore && !loading ? (
        <div className="history-more" ref={sentinel}>
          <button
            type="button"
            className="secondary-button"
            onClick={history.loadMore}
            disabled={loadingMore}
          >
            {loadingMore ? '正在加载…' : '加载更多'}
          </button>
        </div>
      ) : null}
    </>
  );
}
