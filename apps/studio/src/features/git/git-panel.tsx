import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
} from 'react';
import { ArrowDown, ArrowUp, Folder, GitBranch, MoreHorizontal, RotateCcw, X } from 'lucide-react';

import {
  GitApiError,
  commitGitChanges,
  createGitBranchRequest,
  fetchGitStatus,
  type GitStatusEntry,
  type GitStatusResponse,
} from './git-api.js';
import { GitHistory } from './git-history.js';

/** The diff view is code-split like the file tree viewer; it loads on first use. */
const FileDiffView = lazy(() =>
  import('../files-tree/file-diff-view.js').then((module) => ({
    default: module.FileDiffView,
  })),
);

export interface GitPanelProps {
  readonly projectId: string | undefined;
  readonly folderPath: string | undefined;
  readonly onSetFolder: () => void;
  /** True while an Agent run is streaming; the panel refreshes when it ends. */
  readonly isRunning: boolean;
}

type LoadState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly code: string; readonly message: string }
  | { readonly kind: 'ready'; readonly status: GitStatusResponse };

/** Short label for the state of one changed path. */
export function describeGitEntry(entry: GitStatusEntry): { label: string; staged: boolean } {
  if (entry.kind === 'untracked') return { label: '未跟踪', staged: false };
  if (entry.kind === 'conflicted') return { label: '冲突', staged: false };
  const code = entry.workTree !== '.' ? entry.workTree : entry.index;
  const labels: Record<string, string> = {
    M: '修改',
    A: '新增',
    D: '删除',
    R: '重命名',
    C: '复制',
    T: '类型变更',
  };
  return { label: labels[code] ?? code, staged: entry.index !== '.' };
}

/** Splits a folder path into the parent part (with its trailing separator) and the last segment. */
export function splitFolderPath(folderPath: string): { parent: string; name: string } {
  const trimmed = folderPath.replace(/[\\/]+$/, '');
  const cut = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  if (cut < 0) return { parent: '', name: trimmed === '' ? folderPath : trimmed };
  return { parent: trimmed.slice(0, cut + 1), name: trimmed.slice(cut + 1) };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : '操作失败';
}

/**
 * Git panel: repository folder, current branch, upstream state and the commit
 * history. Changed files with checkboxes and the commit form appear only while
 * the work tree has changes; a new-branch form opens from the "更多" menu. Reads and writes go through the Server
 * Git routes (no shell, local machine only); a file name opens the same
 * single-file diff as the file tree. Actions here are the user's own, so they
 * do not go through Agent Approval.
 */
export function GitPanel({
  projectId,
  folderPath,
  onSetFolder,
  isRunning,
}: GitPanelProps): ReactElement {
  const [state, setState] = useState<LoadState>({ kind: 'loading' });
  const [revision, setRevision] = useState(0);
  const [unchecked, setUnchecked] = useState<ReadonlySet<string>>(() => new Set());
  const [message, setMessage] = useState('');
  const [branchName, setBranchName] = useState('');
  const [busy, setBusy] = useState<'commit' | 'branch' | null>(null);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [diffPath, setDiffPath] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [branchFormOpen, setBranchFormOpen] = useState(false);
  const epoch = useRef(0);

  const refresh = useCallback(() => setRevision((current) => current + 1), []);

  useEffect(() => {
    if (projectId === undefined || projectId === '' || folderPath === undefined) {
      return;
    }
    const controller = new AbortController();
    const current = ++epoch.current;
    void fetchGitStatus(projectId, { signal: controller.signal })
      .then((status) => {
        if (controller.signal.aborted || epoch.current !== current) return;
        setState({ kind: 'ready', status });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted || epoch.current !== current) return;
        setState({
          kind: 'error',
          code: error instanceof GitApiError ? error.code : 'git-failed',
          message: messageOf(error),
        });
      });
    return () => controller.abort();
  }, [projectId, folderPath, revision]);

  // A run that just ended may have changed files or committed.
  const wasRunning = useRef(isRunning);
  useEffect(() => {
    if (wasRunning.current && !isRunning) refresh();
    wasRunning.current = isRunning;
  }, [isRunning, refresh]);

  // A different project starts from a clean form.
  useEffect(() => {
    setState({ kind: 'loading' });
    setUnchecked(new Set());
    setMessage('');
    setBranchName('');
    setNotice(null);
    setDiffPath(null);
    setMenuOpen(false);
    setBranchFormOpen(false);
  }, [projectId]);

  const status = state.kind === 'ready' && state.status.isRepository ? state.status : undefined;
  const entries = useMemo(() => status?.entries ?? [], [status]);
  const selected = useMemo(
    () => entries.filter((entry) => !unchecked.has(entry.path)),
    [entries, unchecked],
  );
  const canCommit = busy === null && selected.length > 0 && message.trim() !== '';

  function toggle(path: string): void {
    setUnchecked((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }

  function toggleAll(): void {
    setUnchecked(
      selected.length === entries.length ? new Set(entries.map((e) => e.path)) : new Set(),
    );
  }

  async function commit(): Promise<void> {
    if (projectId === undefined || !canCommit) return;
    setBusy('commit');
    setNotice(null);
    try {
      const paths = selected.flatMap((entry) =>
        entry.originalPath === undefined ? [entry.path] : [entry.path, entry.originalPath],
      );
      const result = await commitGitChanges(projectId, { message: message.trim(), paths });
      setNotice({ kind: 'ok', text: `已提交 ${result.commit}：${result.summary}` });
      setMessage('');
      setUnchecked(new Set());
      setDiffPath(null);
      refresh();
    } catch (error: unknown) {
      setNotice({ kind: 'error', text: messageOf(error) });
    } finally {
      setBusy(null);
    }
  }

  async function createBranch(): Promise<void> {
    const name = branchName.trim();
    if (projectId === undefined || name === '' || busy !== null) return;
    setBusy('branch');
    setNotice(null);
    try {
      const created = await createGitBranchRequest(projectId, name);
      setNotice({ kind: 'ok', text: `已新建并切换到分支 ${created}` });
      setBranchName('');
      setBranchFormOpen(false);
      refresh();
    } catch (error: unknown) {
      setNotice({ kind: 'error', text: messageOf(error) });
    } finally {
      setBusy(null);
    }
  }

  if (projectId === undefined || projectId === '') {
    return (
      <div className="panel-body git-panel" role="region" aria-label="Git">
        <div className="file-tree-empty">
          <GitBranch aria-hidden="true" />
          <p>打开一个项目后查看它的 Git 状态。</p>
        </div>
      </div>
    );
  }

  if (folderPath === undefined) {
    return (
      <div className="panel-body git-panel" role="region" aria-label="Git">
        <div className="file-tree-empty">
          <Folder aria-hidden="true" />
          <p>该项目还没有设置文件夹，没有可查看的 Git 仓库。</p>
          <button type="button" className="file-tree-set-folder" onClick={onSetFolder}>
            设置项目文件夹
          </button>
        </div>
      </div>
    );
  }

  if (state.kind === 'loading') {
    return (
      <div className="panel-body git-panel" role="region" aria-label="Git">
        <p className="file-tree-hint">加载中…</p>
      </div>
    );
  }

  if (state.kind === 'error') {
    return (
      <div className="panel-body git-panel" role="region" aria-label="Git">
        <p className="file-tree-error" role="alert">
          {state.message}
        </p>
        <div className="git-panel-actions">
          <button type="button" className="git-panel-button" onClick={refresh}>
            重试
          </button>
        </div>
      </div>
    );
  }

  if (status === undefined) {
    return (
      <div className="panel-body git-panel" role="region" aria-label="Git">
        <div className="file-tree-empty">
          <GitBranch aria-hidden="true" />
          <p>项目文件夹不是 Git 仓库。</p>
          <p className="git-panel-hint">
            在该文件夹里运行 <code>git init</code> 后，点击刷新即可使用提交和分支功能。
          </p>
          <button type="button" className="git-panel-button" onClick={refresh}>
            刷新
          </button>
        </div>
      </div>
    );
  }

  const folder = splitFolderPath(folderPath);
  const dirty = entries.length > 0;

  return (
    <div className="panel-body git-panel" role="region" aria-label="Git">
      <div className="git-panel-repo" title={folderPath}>
        <Folder aria-hidden="true" />
        <span className="git-panel-repo-path">
          {folder.parent === '' ? null : <span>{folder.parent}</span>}
          <strong>{folder.name}</strong>
        </span>
        <span className="git-panel-badge">项目</span>
      </div>
      <div className="git-panel-header">
        <GitBranch aria-hidden="true" />
        <strong className="git-panel-branch" title={status.branch ?? undefined}>
          {status.branch ?? '（分离的 HEAD）'}
        </strong>
        {status.upstream === null ? (
          <span className="git-panel-upstream">无上游分支</span>
        ) : (
          <span className="git-panel-upstream" title={status.upstream}>
            {status.upstream}
            <span className="git-panel-count" aria-label={`领先 ${status.ahead}`}>
              <ArrowUp aria-hidden="true" />
              {status.ahead}
            </span>
            <span className="git-panel-count" aria-label={`落后 ${status.behind}`}>
              <ArrowDown aria-hidden="true" />
              {status.behind}
            </span>
          </span>
        )}
        <span className={`git-panel-state${dirty ? ' git-panel-state-dirty' : ''}`}>
          {dirty ? `${entries.length} 个改动` : '干净'}
        </span>
        <button
          type="button"
          className="icon-button"
          aria-label="刷新 Git 状态"
          title="刷新"
          onClick={refresh}
        >
          <RotateCcw aria-hidden="true" />
        </button>
        <div className="git-panel-menu">
          <button
            type="button"
            className="icon-button"
            aria-label="更多 Git 操作"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            title="更多"
            onClick={() => setMenuOpen((open) => !open)}
          >
            <MoreHorizontal aria-hidden="true" />
          </button>
          {menuOpen ? (
            <div className="git-panel-menu-list" role="menu" aria-label="更多 Git 操作">
              <button
                type="button"
                role="menuitem"
                className="git-panel-menu-item"
                onClick={() => {
                  setMenuOpen(false);
                  setBranchFormOpen(true);
                }}
              >
                新建分支…
              </button>
            </div>
          ) : null}
        </div>
      </div>

      {notice === null ? null : (
        <p
          className={notice.kind === 'ok' ? 'git-panel-notice' : 'file-tree-error'}
          role={notice.kind === 'ok' ? 'status' : 'alert'}
        >
          {notice.text}
        </p>
      )}

      {branchFormOpen ? (
        <section className="git-panel-section" aria-label="新建分支">
          <div className="git-panel-branch-row">
            <input
              type="text"
              className="file-tree-filter"
              aria-label="新分支名"
              placeholder="新分支名，例如 feat/login"
              spellCheck={false}
              autoFocus
              value={branchName}
              disabled={busy !== null}
              onChange={(event) => setBranchName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void createBranch();
                if (event.key === 'Escape') setBranchFormOpen(false);
              }}
            />
            <button
              type="button"
              className="git-panel-button"
              disabled={busy !== null || branchName.trim() === ''}
              onClick={() => void createBranch()}
            >
              {busy === 'branch' ? '创建中…' : '新建并切换'}
            </button>
            <button
              type="button"
              className="git-panel-button"
              onClick={() => setBranchFormOpen(false)}
            >
              取消
            </button>
          </div>
        </section>
      ) : null}

      {dirty ? (
        <>
          <section className="git-panel-section" aria-label="改动文件">
            <div className="git-panel-section-heading">
              <label className="git-panel-check">
                <input
                  type="checkbox"
                  aria-label="全选改动文件"
                  checked={entries.length > 0 && selected.length === entries.length}
                  disabled={entries.length === 0}
                  onChange={toggleAll}
                />
                改动文件
              </label>
              <span className="git-panel-count-text">
                {entries.length === 0 ? '无改动' : `已选 ${selected.length}/${entries.length}`}
              </span>
            </div>
            {entries.length === 0 ? (
              <p className="file-tree-hint">工作区干净，没有可提交的改动。</p>
            ) : (
              <ul className="git-panel-files">
                {entries.map((entry) => {
                  const info = describeGitEntry(entry);
                  return (
                    <li
                      key={entry.path}
                      className={`git-panel-file${diffPath === entry.path ? ' git-panel-file-active' : ''}`}
                    >
                      <input
                        type="checkbox"
                        aria-label={`提交 ${entry.path}`}
                        checked={!unchecked.has(entry.path)}
                        onChange={() => toggle(entry.path)}
                      />
                      <button
                        type="button"
                        className="git-panel-file-name"
                        title={entry.path}
                        aria-label={`查看 ${entry.path} 的改动`}
                        onClick={() => setDiffPath(diffPath === entry.path ? null : entry.path)}
                      >
                        {entry.path}
                      </button>
                      <span className="git-panel-file-state">
                        {info.staged ? '已暂存 · ' : ''}
                        {info.label}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {diffPath === null ? null : (
            <section className="git-panel-diff" aria-label="文件改动">
              <div className="file-viewer-bar">
                <span className="file-viewer-path" title={diffPath}>
                  {diffPath}
                </span>
                <button
                  type="button"
                  className="icon-button"
                  aria-label="关闭改动"
                  title="关闭"
                  onClick={() => setDiffPath(null)}
                >
                  <X aria-hidden="true" />
                </button>
              </div>
              <div className="file-viewer">
                <Suspense fallback={<p className="file-tree-hint">加载改动…</p>}>
                  <FileDiffView projectId={projectId} path={diffPath} />
                </Suspense>
              </div>
            </section>
          )}

          <section className="git-panel-section" aria-label="提交">
            <textarea
              className="git-panel-input"
              aria-label="提交信息"
              placeholder="提交信息"
              rows={3}
              value={message}
              disabled={busy !== null}
              onChange={(event) => setMessage(event.target.value)}
            />
            <div className="git-panel-actions">
              <button
                type="button"
                className="git-panel-button git-panel-button-primary"
                disabled={!canCommit}
                onClick={() => void commit()}
              >
                {busy === 'commit' ? '提交中…' : `提交 ${selected.length} 个文件`}
              </button>
            </div>
            <p className="git-panel-hint">提交会运行仓库里的 Git 钩子（pre-commit 等）。</p>
          </section>
        </>
      ) : null}

      <GitHistory projectId={projectId} revision={revision} />
    </div>
  );
}
