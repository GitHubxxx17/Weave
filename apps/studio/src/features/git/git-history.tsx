import { Suspense, lazy, useCallback, useEffect, useRef, useState, type ReactElement } from 'react';
import { ChevronDown, ChevronRight, X } from 'lucide-react';

import {
  GitApiError,
  fetchGitCommitFileContents,
  fetchGitCommitFiles,
  fetchGitLog,
  type GitCommit,
  type GitCommitFile,
} from './git-api.js';

/** The diff view is code-split like the file tree viewer; it loads on first use. */
const CapturedFileDiffView = lazy(() =>
  import('../files-tree/file-diff-view.js').then((module) => ({
    default: module.CapturedFileDiffView,
  })),
);

/** Commits loaded per request. */
export const gitHistoryPageSize = 50;

/** Short Chinese relative time: 刚刚 / N分钟 / N小时 / N天 / a date for older commits. */
export function formatRelativeTime(iso: string, now: number = Date.now()): string {
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return '';
  const seconds = Math.max(0, Math.floor((now - time) / 1000));
  if (seconds < 60) return '刚刚';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}分钟`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}小时`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}天`;
  const date = new Date(time);
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

const fileStatusLabels: Record<GitCommitFile['status'], string> = {
  A: '新增',
  M: '修改',
  D: '删除',
  R: '重命名',
  C: '复制',
  T: '类型变更',
};

/** Short label for the state of one file in a commit. */
export function describeCommitFile(file: GitCommitFile): string {
  return fileStatusLabels[file.status];
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : '加载失败';
}

type ListState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly message: string }
  | {
      readonly kind: 'ready';
      readonly commits: readonly GitCommit[];
      readonly hasMore: boolean;
    };

type FilesState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly message: string }
  | {
      readonly kind: 'ready';
      readonly files: readonly GitCommitFile[];
      readonly truncated: boolean;
    };

export interface GitHistoryProps {
  readonly projectId: string;
  /** Bumped by the panel on refresh, commit, branch creation and Agent run end. */
  readonly revision: number;
}

/**
 * The "提交" list of the Git panel: newest first, the next page loads when the
 * end of the list scrolls into view, a click expands a commit into its files
 * and a file opens that commit's single-file diff.
 */
export function GitHistory({ projectId, revision }: GitHistoryProps): ReactElement {
  const [state, setListState] = useState<ListState>({ kind: 'loading' });
  // The latest list, written together with every state update. Observer
  // callbacks can run between a commit and the effect that rebuilds the
  // observer, so `loadMore` reads this ref instead of a render closure.
  const stateRef = useRef<ListState>({ kind: 'loading' });
  const setState = useCallback((next: ListState): void => {
    stateRef.current = next;
    setListState(next);
  }, []);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [files, setFiles] = useState<FilesState>({ kind: 'loading' });
  const [openFile, setOpenFile] = useState<string | null>(null);
  const epoch = useRef(0);
  const sentinel = useRef<HTMLDivElement | null>(null);
  const loadingMoreRef = useRef(false);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const controller = new AbortController();
    const current = ++epoch.current;
    loadingMoreRef.current = false;
    setLoadingMore(false);
    setMoreError(null);
    void fetchGitLog(
      projectId,
      { limit: gitHistoryPageSize, skip: 0 },
      { signal: controller.signal },
    )
      .then((page) => {
        if (controller.signal.aborted || epoch.current !== current) return;
        setNow(Date.now());
        setState(
          page.isRepository
            ? { kind: 'ready', commits: page.commits, hasMore: page.hasMore }
            : { kind: 'ready', commits: [], hasMore: false },
        );
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted || epoch.current !== current) return;
        setState({ kind: 'error', message: messageOf(error) });
      });
    return () => controller.abort();
  }, [projectId, revision, setState]);

  // A different project starts collapsed with a fresh list.
  useEffect(() => {
    setState({ kind: 'loading' });
    setExpanded(null);
    setOpenFile(null);
  }, [projectId, setState]);

  const loadMore = useCallback(async () => {
    const state = stateRef.current;
    if (state.kind !== 'ready' || !state.hasMore || loadingMoreRef.current) return;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    setMoreError(null);
    const current = epoch.current;
    try {
      const page = await fetchGitLog(projectId, {
        limit: gitHistoryPageSize,
        skip: state.commits.length,
      });
      if (epoch.current !== current) return;
      if (page.isRepository) {
        setState({
          kind: 'ready',
          commits: [
            ...state.commits,
            ...page.commits.filter(
              (commit) => !state.commits.some((known) => known.sha === commit.sha),
            ),
          ],
          hasMore: page.hasMore,
        });
      } else {
        setState({ kind: 'ready', commits: state.commits, hasMore: false });
      }
    } catch (error: unknown) {
      if (epoch.current === current) setMoreError(messageOf(error));
    } finally {
      loadingMoreRef.current = false;
      setLoadingMore(false);
    }
  }, [projectId, setState]);

  const canObserve = typeof IntersectionObserver !== 'undefined';
  const hasMore = state.kind === 'ready' && state.hasMore;
  useEffect(() => {
    const target = sentinel.current;
    if (!canObserve || target === null || !hasMore || moreError !== null) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) void loadMore();
    });
    observer.observe(target);
    return () => observer.disconnect();
  }, [canObserve, hasMore, loadMore, moreError]);

  // The expanded commit's files load once per expansion.
  useEffect(() => {
    if (expanded === null) return;
    const controller = new AbortController();
    setFiles({ kind: 'loading' });
    void fetchGitCommitFiles(projectId, expanded, { signal: controller.signal })
      .then((result) => {
        if (controller.signal.aborted) return;
        setFiles(
          result.isRepository
            ? { kind: 'ready', files: result.files, truncated: result.truncated }
            : { kind: 'ready', files: [], truncated: false },
        );
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setFiles({ kind: 'error', message: messageOf(error) });
      });
    return () => controller.abort();
  }, [projectId, expanded]);

  function toggle(sha: string): void {
    setOpenFile(null);
    setExpanded((current) => (current === sha ? null : sha));
  }

  if (state.kind === 'loading') {
    return (
      <section className="git-panel-section" aria-label="提交历史">
        <div className="git-panel-section-heading">
          <strong>提交</strong>
        </div>
        <p className="file-tree-hint">加载提交…</p>
      </section>
    );
  }

  if (state.kind === 'error') {
    return (
      <section className="git-panel-section" aria-label="提交历史">
        <div className="git-panel-section-heading">
          <strong>提交</strong>
        </div>
        <p className="file-tree-error" role="alert">
          {state.message}
        </p>
      </section>
    );
  }

  return (
    <section className="git-panel-section" aria-label="提交历史">
      <div className="git-panel-section-heading">
        <strong>提交</strong>
        <span className="git-panel-count-text">
          {state.commits.length === 0
            ? '还没有提交'
            : `已加载 ${state.commits.length} 条${state.hasMore ? '' : '（全部）'}`}
        </span>
      </div>
      {state.commits.length === 0 ? (
        <p className="file-tree-hint">还没有提交。</p>
      ) : (
        <ul className="git-history-list">
          {state.commits.map((commit) => {
            const isHead = commit.refs.some((ref) => ref.kind === 'head');
            const isOpen = expanded === commit.sha;
            const time = formatRelativeTime(commit.authoredAt, now);
            return (
              <li key={commit.sha} className="git-history-item">
                <button
                  type="button"
                  className={`git-history-row${isHead ? ' git-history-row-head' : ''}${isOpen ? ' git-history-row-open' : ''}`}
                  aria-expanded={isOpen}
                  aria-label={`提交 ${commit.shortSha} ${commit.subject}`}
                  title={commit.subject}
                  onClick={() => toggle(commit.sha)}
                >
                  <span className="git-history-chevron" aria-hidden="true">
                    {isOpen ? <ChevronDown /> : <ChevronRight />}
                  </span>
                  <span className="git-history-main">
                    <span className="git-history-line">
                      <code className="git-history-sha">{commit.shortSha}</code>
                      <span className="git-history-subject">{commit.subject}</span>
                    </span>
                    <span className="git-history-meta">
                      {commit.refs.map((ref) => (
                        <span
                          key={`${ref.kind}:${ref.name}`}
                          className={`git-history-ref git-history-ref-${ref.kind}`}
                          title={ref.kind === 'tag' ? `标签 ${ref.name}` : ref.name}
                        >
                          {ref.name}
                        </span>
                      ))}
                      <span className="git-history-author">
                        {commit.authorName}
                        {time === '' ? '' : ` · ${time}`}
                      </span>
                    </span>
                  </span>
                </button>
                {isOpen ? (
                  <div className="git-history-detail">
                    {files.kind === 'loading' ? (
                      <p className="file-tree-hint">加载改动文件…</p>
                    ) : files.kind === 'error' ? (
                      <p className="file-tree-error" role="alert">
                        {files.message}
                      </p>
                    ) : files.files.length === 0 ? (
                      <p className="file-tree-hint">该提交没有项目文件夹内的文件改动。</p>
                    ) : (
                      <ul className="git-history-files">
                        {files.files.map((file) => (
                          <li key={`${file.path}:${file.originalPath ?? ''}`}>
                            <button
                              type="button"
                              className={`git-history-file${openFile === file.path ? ' git-history-file-active' : ''}`}
                              title={
                                file.originalPath === undefined
                                  ? file.path
                                  : `${file.originalPath} → ${file.path}`
                              }
                              aria-label={`查看 ${file.path} 在 ${commit.shortSha} 的改动`}
                              onClick={() =>
                                setOpenFile((current) => (current === file.path ? null : file.path))
                              }
                            >
                              <span className="git-history-file-name">
                                {file.originalPath === undefined
                                  ? file.path
                                  : `${file.originalPath} → ${file.path}`}
                              </span>
                              <span className="git-history-file-state">
                                {describeCommitFile(file)}
                              </span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                    {files.kind === 'ready' && files.truncated ? (
                      <p className="git-panel-hint">文件太多，只显示前一部分。</p>
                    ) : null}
                    {openFile === null ? null : (
                      <CommitFileDiff
                        projectId={projectId}
                        sha={commit.sha}
                        path={openFile}
                        originalPath={
                          files.kind === 'ready'
                            ? files.files.find((file) => file.path === openFile)?.originalPath
                            : undefined
                        }
                        onClose={() => setOpenFile(null)}
                      />
                    )}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      {state.hasMore ? (
        <div ref={sentinel} className="git-history-more">
          {moreError !== null ? (
            <p className="file-tree-error" role="alert">
              {moreError}
            </p>
          ) : null}
          {loadingMore ? (
            <p className="file-tree-hint">加载更多…</p>
          ) : canObserve && moreError === null ? null : (
            <button type="button" className="git-panel-button" onClick={() => void loadMore()}>
              {moreError === null ? '加载更多' : '重试'}
            </button>
          )}
        </div>
      ) : null}
    </section>
  );
}

type DiffState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly message: string }
  | {
      readonly kind: 'ready';
      readonly oldContent: string | null;
      readonly newContent: string | null;
      readonly truncated: boolean;
    };

function CommitFileDiff({
  projectId,
  sha,
  path,
  originalPath,
  onClose,
}: {
  readonly projectId: string;
  readonly sha: string;
  readonly path: string;
  readonly originalPath: string | undefined;
  readonly onClose: () => void;
}): ReactElement {
  const [state, setState] = useState<DiffState>({ kind: 'loading' });

  useEffect(() => {
    const controller = new AbortController();
    setState({ kind: 'loading' });
    void fetchGitCommitFileContents(projectId, sha, path, {
      signal: controller.signal,
      ...(originalPath === undefined ? {} : { originalPath }),
    })
      .then((result) => {
        if (controller.signal.aborted) return;
        setState(
          result.isRepository
            ? {
                kind: 'ready',
                oldContent: result.oldContent,
                newContent: result.newContent,
                truncated: result.truncated,
              }
            : { kind: 'error', message: '项目文件夹不是 Git 仓库' },
        );
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setState({
          kind: 'error',
          message:
            error instanceof GitApiError || error instanceof Error ? error.message : '加载失败',
        });
      });
    return () => controller.abort();
  }, [projectId, sha, path, originalPath]);

  return (
    <div className="git-panel-diff git-history-diff" role="region" aria-label="提交文件改动">
      <div className="file-viewer-bar">
        <span className="file-viewer-path" title={path}>
          {path}
        </span>
        <button
          type="button"
          className="icon-button"
          aria-label="关闭改动"
          title="关闭"
          onClick={onClose}
        >
          <X aria-hidden="true" />
        </button>
      </div>
      <div className="file-viewer">
        {state.kind === 'loading' ? (
          <p className="file-tree-hint">加载改动…</p>
        ) : state.kind === 'error' ? (
          <p className="file-tree-error" role="alert">
            {state.message}
          </p>
        ) : (
          <>
            {state.truncated ? (
              <p className="file-viewer-note">文件较大，只比较了前 1 MiB。</p>
            ) : null}
            {state.oldContent !== null && state.oldContent === state.newContent ? (
              <p className="file-viewer-note">文件内容没有变化（仅重命名或权限变化）。</p>
            ) : (
              <Suspense fallback={<p className="file-tree-hint">加载改动…</p>}>
                <CapturedFileDiffView
                  path={path}
                  oldContent={state.oldContent ?? ''}
                  newContent={state.newContent ?? ''}
                  existedBefore={state.oldContent !== null}
                />
              </Suspense>
            )}
          </>
        )}
      </div>
    </div>
  );
}
