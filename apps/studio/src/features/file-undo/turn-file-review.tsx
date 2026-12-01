import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactElement,
} from 'react';
import { ChevronRight, FileDiff, FileText, PanelRight, Undo2 } from 'lucide-react';
import { splitPath } from '../panel/panel-data.js';
import type { UndoFileResult, UndoRequest } from './file-undo-api.js';
import { createTurnFileReviewStore, type TurnFileReviewStore } from './turn-file-review-store.js';
import { barCells, fileLineStats, type LineStats } from './turn-file-stats.js';
import './turn-file-review.css';
const CapturedDiff = lazy(() =>
  import('../files-tree/file-diff-view.js').then((module) => ({
    default: module.CapturedFileDiffView,
  })),
);
const labels: Record<UndoFileResult['status'], string> = {
  restored: '已恢复',
  'already-restored': '已是原始状态',
  conflict: '存在冲突，已保留当前文件',
  failed: '恢复失败',
  unavailable: '无法安全撤销',
};
const reasons: Record<string, string> = {
  'legacy-snapshot': '旧快照缺少成功写入证明',
  'missing-write-intent': '缺少写入意图记录',
  'missing-write-outcome': '缺少成功写入结果',
  'snapshot-capture-failed': '写前原文未完整保存',
  'incomplete-write-evidence': '写入证明不完整',
  'incomplete-write-chain': '本轮存在无法验证的中间修改',
  'workspace-root-changed': '项目文件夹已改变',
  'snapshot-integrity': '快照内容校验失败',
  'current-content-changed': '文件已有后续修改',
  'symlink-path': '路径包含符号链接',
  'path-alias-conflict': '多个路径指向同一实际文件，本轮无法安全拆分',
  'filesystem-error': '文件访问失败，可重试',
};
export interface TurnFileReviewProps {
  readonly projectId: string;
  readonly sessionId: string;
  readonly turnId: string;
  readonly disabled: boolean;
  readonly store?: TurnFileReviewStore;
  /** Opens the right-hand "改动文件" panel; the button is hidden when absent. */
  readonly onOpenChangedFiles?: (() => void) | undefined;
}

function ChangeBar({ stats }: { readonly stats: LineStats }): ReactElement {
  const cells = barCells(stats);
  return (
    <span className="turn-changes-bar" aria-hidden="true" data-added={cells.added}>
      {[0, 1, 2, 3, 4].map((index) => (
        <span
          key={index}
          className={
            index < cells.added
              ? 'is-added'
              : index < cells.added + cells.removed
                ? 'is-removed'
                : ''
          }
        />
      ))}
    </span>
  );
}

/**
 * Card under a finished reply listing the files the Turn changed. It loads the
 * review on mount and renders nothing until the Server reports at least one file.
 */
export function TurnFileReview({
  projectId,
  sessionId,
  turnId,
  disabled,
  store: providedStore,
  onOpenChangedFiles,
}: TurnFileReviewProps): ReactElement | null {
  const [localStore] = useState(createTurnFileReviewStore);
  const store = providedStore ?? localStore;
  const owner = useMemo(() => ({ projectId, sessionId, turnId }), [projectId, sessionId, turnId]);
  const subscribe = useCallback(
    (listener: () => void) => store.subscribe(owner, listener),
    [store, owner],
  );
  const getSnapshot = useCallback(() => store.get(owner), [store, owner]);
  const { review, results, error, loading, confirm, pending, diffPath } = useSyncExternalStore(
    subscribe,
    getSnapshot,
  );
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  const requested = review !== undefined || loading || error !== '';
  useEffect(() => {
    if (!requested) void store.load(owner);
  }, [store, owner, requested]);
  const stats = useMemo(() => {
    const perFile = new Map(review?.files.map((file) => [file.path, fileLineStats(file)]));
    let added = 0;
    let removed = 0;
    for (const value of perFile.values()) {
      added += value?.added ?? 0;
      removed += value?.removed ?? 0;
    }
    return { perFile, added, removed };
  }, [review]);
  const setConfirm = (value: boolean) => store.set(owner, { confirm: value });
  const setDiffPath = (value: string | undefined) => store.set(owner, { diffPath: value });
  function restore(input?: UndoRequest) {
    return store.restore(owner, () => disabledRef.current, input);
  }
  const files = review?.files ?? [];
  if (files.length === 0) {
    // A failed first load keeps a compact retry instead of hiding a real change.
    return review === undefined && error !== '' ? (
      <div className="turn-changes turn-changes-error">
        <p role="alert">{error}</p>
        <button type="button" disabled={loading} onClick={() => void store.load(owner)}>
          重试加载改动文件
        </button>
      </div>
    ) : null;
  }
  const canRestore = files.some((file) => file.unavailableReason === undefined);
  const retryable =
    results?.some((result) => result.status === 'failed' || result.status === 'conflict') ?? false;
  const showRestore = canRestore && pending === undefined && (results === undefined || retryable);
  const restoreLabel = retryable ? '重试未恢复文件' : '撤销本轮文件改动';
  return (
    <section className="turn-changes" aria-label="本轮文件改动">
      <header className="turn-changes-header">
        <FileDiff className="turn-changes-icon" aria-hidden="true" />
        <h4 className="turn-changes-title">
          {files.length} 个文件已更改
          {[
            stats.added > 0 ? `${stats.added} 处新增` : '',
            stats.removed > 0 ? `${stats.removed} 处删除` : '',
          ]
            .filter((part) => part !== '')
            .map((part) => ` · ${part}`)
            .join('')}
        </h4>
        {onOpenChangedFiles === undefined ? null : (
          <button
            type="button"
            className="turn-changes-icon-button"
            aria-label="在改动文件面板中查看"
            title="在改动文件面板中查看"
            onClick={onOpenChangedFiles}
          >
            <PanelRight aria-hidden="true" />
          </button>
        )}
        {showRestore ? (
          <button
            type="button"
            className="turn-changes-icon-button"
            aria-label={restoreLabel}
            title={restoreLabel}
            disabled={loading || disabled}
            onClick={() => setConfirm(!confirm)}
          >
            <Undo2 aria-hidden="true" />
          </button>
        ) : null}
      </header>
      {showRestore && confirm ? (
        <div className="turn-file-confirm">
          <p>
            确认恢复本轮文件原文并删除本轮新建文件？其他进程或后续修改会保留并显示冲突。此操作不撤销命令或外部工具的副作用。
          </p>
          <button type="button" disabled={loading || disabled} onClick={() => void restore()}>
            确认撤销
          </button>
          <button type="button" disabled={loading} onClick={() => setConfirm(false)}>
            取消
          </button>
        </div>
      ) : null}
      {loading ? (
        <p className="turn-changes-note" role="status">
          处理中…
        </p>
      ) : null}
      {error ? (
        <p className="turn-changes-note turn-changes-note-error" role="alert">
          {error}
        </p>
      ) : null}
      <ul className="turn-changes-files">
        {files.map((file) => {
          const result = results?.find((entry) => entry.path === file.path);
          const { name, directory } = splitPath(file.path);
          const lines = stats.perFile.get(file.path);
          const expandable = file.afterContent !== undefined;
          const expanded = expandable && diffPath === file.path;
          return (
            <li key={file.path} className="turn-changes-file">
              <button
                type="button"
                className="turn-changes-row"
                aria-expanded={expandable ? expanded : undefined}
                aria-label={expandable ? `查看 ${file.path} Diff` : undefined}
                disabled={!expandable}
                title={file.path}
                onClick={() => setDiffPath(expanded ? undefined : file.path)}
              >
                <ChevronRight
                  className={expanded ? 'turn-changes-chevron is-open' : 'turn-changes-chevron'}
                  aria-hidden="true"
                />
                <FileText className="turn-changes-file-icon" aria-hidden="true" />
                <span className="turn-changes-path">
                  <span className="turn-changes-name">{name}</span>
                  {directory === '' ? null : <span className="turn-changes-dir">{directory}</span>}
                </span>
                {lines === undefined ? null : (
                  <>
                    <ChangeBar stats={lines} />
                    {lines.added > 0 ? (
                      <span className="turn-changes-count is-added">+{lines.added}</span>
                    ) : null}
                    {lines.removed > 0 ? (
                      <span className="turn-changes-count is-removed">-{lines.removed}</span>
                    ) : null}
                  </>
                )}
              </button>
              {file.unavailableReason ? (
                <p className="turn-changes-note">
                  无法安全撤销：{reasons[file.unavailableReason] ?? '文件写入证明不完整'}
                </p>
              ) : null}
              {result ? (
                <p className="turn-changes-note" role="status">
                  {labels[result.status]}
                  {reasons[result.reason] ? `：${reasons[result.reason]}` : ''}
                </p>
              ) : null}
              {expanded && file.afterContent !== undefined ? (
                <div className="turn-changes-diff">
                  <Suspense fallback={<p className="turn-changes-note">加载 Diff…</p>}>
                    <CapturedDiff
                      path={file.path}
                      oldContent={file.previousContent}
                      newContent={file.afterContent}
                      existedBefore={file.existedBefore}
                    />
                  </Suspense>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
      {pending !== undefined ? (
        <div className="turn-changes-footer">
          <button
            type="button"
            disabled={loading || disabled}
            onClick={() => void restore(pending)}
          >
            {error ? '重试原请求' : '继续未完成请求'}
          </button>
        </div>
      ) : null}
    </section>
  );
}
