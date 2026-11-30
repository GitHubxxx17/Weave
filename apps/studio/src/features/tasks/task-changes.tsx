import { useCallback, useEffect, useState, type ReactElement } from 'react';
import { FileDiff, GitMerge, Trash2 } from 'lucide-react';
import {
  applyTaskChanges,
  discardTaskChanges,
  getTaskChangeDiff,
  getTaskChanges,
  TaskChangesApiError,
  type TaskChanges,
} from './task-changes-api.js';

const statusLabels: Readonly<Record<string, string>> = {
  added: '新增',
  modified: '修改',
  deleted: '删除',
  renamed: '重命名',
};

type Outcome =
  | { readonly kind: 'applied'; readonly count: number; readonly more: boolean }
  | { readonly kind: 'discarded' }
  | { readonly kind: 'gone' };

function errorMessage(error: unknown): string {
  return error instanceof TaskChangesApiError ? error.message : '请求失败，请重试';
}

function DiffLines({ text }: { readonly text: string }): ReactElement {
  const lines = text.replace(/\n$/, '').split('\n');
  // The header lines before the first hunk only repeat the file name.
  const start = Math.max(
    0,
    lines.findIndex((line) => line.startsWith('@@')),
  );
  return (
    <pre className="task-changes-diff" aria-label="文件改动">
      {lines.slice(start).map((line, index) => (
        <span
          key={index}
          className={
            line.startsWith('+')
              ? 'task-changes-line task-changes-added'
              : line.startsWith('-')
                ? 'task-changes-line task-changes-removed'
                : 'task-changes-line'
          }
        >
          {line === '' ? ' ' : line}
        </span>
      ))}
    </pre>
  );
}

/** Lists what a worktree task changed and lets the user apply or discard it. */
export function TaskChangesSection({
  rootSessionId,
  taskId,
  title,
}: {
  readonly rootSessionId: string;
  readonly taskId: string;
  readonly title: string;
}): ReactElement {
  const [changes, setChanges] = useState<TaskChanges | undefined>();
  const [outcome, setOutcome] = useState<Outcome | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [conflicts, setConflicts] = useState<readonly string[]>([]);
  const [busy, setBusy] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [open, setOpen] = useState<string | undefined>();
  const [diff, setDiff] = useState<{ text: string; truncated: boolean } | 'loading' | undefined>();

  const load = useCallback(
    async (signal?: AbortSignal) => {
      try {
        setChanges(await getTaskChanges(rootSessionId, taskId, signal));
        setError(undefined);
      } catch (cause) {
        if (signal?.aborted === true) return;
        if (cause instanceof TaskChangesApiError && cause.code === 'task-changes-not-found')
          setOutcome({ kind: 'gone' });
        else setError(errorMessage(cause));
      }
    },
    [rootSessionId, taskId],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  async function toggle(path: string): Promise<void> {
    if (open === path) {
      setOpen(undefined);
      return;
    }
    setOpen(path);
    setDiff('loading');
    try {
      const result = await getTaskChangeDiff(rootSessionId, taskId, path);
      setDiff({ text: result.diff, truncated: result.truncated });
    } catch (cause) {
      setDiff(undefined);
      setError(errorMessage(cause));
    }
  }

  async function apply(): Promise<void> {
    setBusy(true);
    setError(undefined);
    setConflicts([]);
    try {
      const result = await applyTaskChanges(rootSessionId, taskId);
      setOutcome({ kind: 'applied', count: result.files.length, more: result.filesTruncated });
    } catch (cause) {
      setError(errorMessage(cause));
      if (cause instanceof TaskChangesApiError && cause.code === 'task-changes-conflict')
        setConflicts(cause.conflicts);
    } finally {
      setBusy(false);
    }
  }

  async function discard(): Promise<void> {
    setBusy(true);
    setError(undefined);
    try {
      await discardTaskChanges(rootSessionId, taskId);
      setOutcome({ kind: 'discarded' });
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
      setConfirmDiscard(false);
    }
  }

  if (outcome !== undefined) {
    return (
      <div className="task-changes" role="status">
        {outcome.kind === 'applied'
          ? `已把 ${outcome.count}${outcome.more ? '+' : ''} 个文件的改动应用到项目，worktree 已删除。改动没有提交。`
          : outcome.kind === 'discarded'
            ? '已丢弃这个子任务的改动。'
            : '这个子任务的改动已应用、丢弃或清理。'}
      </div>
    );
  }
  if (changes === undefined)
    return (
      <div className="task-changes" role="status">
        {error ?? '正在读取改动…'}
      </div>
    );
  const label = (text: string) => `${text}：${title}`;
  return (
    <div className="task-changes">
      <p className="task-changes-heading">
        <FileDiff aria-hidden="true" />
        {changes.files.length === 0
          ? '没有文件改动'
          : `改动 ${changes.files.length}${changes.filesTruncated ? '+' : ''} 个文件`}
        <span className="task-changes-branch">{changes.branch}</span>
      </p>
      {changes.files.length === 0 ? null : (
        <ul className="task-changes-files">
          {changes.files.map((file) => (
            <li key={file.path}>
              <button
                type="button"
                className="task-changes-file"
                aria-expanded={open === file.path}
                aria-label={`查看改动：${file.path}`}
                onClick={() => void toggle(file.path)}
              >
                <span className={`task-changes-status task-changes-status-${file.status}`}>
                  {statusLabels[file.status] ?? '变更'}
                </span>
                {file.path}
              </button>
              {open !== file.path ? null : diff === 'loading' || diff === undefined ? (
                <p className="task-changes-hint">正在读取…</p>
              ) : (
                <>
                  <DiffLines text={diff.text} />
                  {diff.truncated ? <p className="task-changes-hint">改动过长，已截断</p> : null}
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {changes.diffStat === '' ? null : (
        <pre className="task-changes-stat" aria-label="改动统计">
          {changes.diffStat.trimEnd()}
        </pre>
      )}
      {error === undefined ? null : (
        <p className="task-changes-error" role="alert">
          {error}
        </p>
      )}
      {conflicts.length === 0 ? null : (
        <ul className="task-changes-conflicts" aria-label="冲突的文件">
          {conflicts.map((path) => (
            <li key={path}>{path}</li>
          ))}
        </ul>
      )}
      <div className="task-changes-actions">
        <button
          type="button"
          className="task-changes-apply"
          disabled={busy}
          onClick={() => void apply()}
          aria-label={label('应用到项目')}
        >
          <GitMerge aria-hidden="true" />
          应用到项目
        </button>
        {confirmDiscard ? (
          <>
            <button
              type="button"
              className="task-changes-discard"
              disabled={busy}
              onClick={() => void discard()}
              aria-label={label('确认丢弃')}
            >
              确认丢弃
            </button>
            <button type="button" disabled={busy} onClick={() => setConfirmDiscard(false)}>
              取消
            </button>
          </>
        ) : (
          <button
            type="button"
            className="task-changes-discard"
            disabled={busy}
            onClick={() => setConfirmDiscard(true)}
            aria-label={label('丢弃')}
          >
            <Trash2 aria-hidden="true" />
            丢弃
          </button>
        )}
      </div>
    </div>
  );
}
