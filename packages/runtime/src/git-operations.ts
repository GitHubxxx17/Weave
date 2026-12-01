import { spawn } from 'node:child_process';
import path from 'node:path';
import { filterCommandEnvironment } from './shell-environment.js';

/**
 * Git operations shared by the Agent Git tools and the Studio Git panel.
 *
 * Every call runs `git` through `execFile` (no shell) in one fixed folder with
 * a filtered environment, a timeout, an output cap and no interactive prompts.
 * Callers pass an already trusted folder; path arguments are validated here.
 * `push`, `reset`, `rebase`, `--amend`, `--no-verify`, branch deletion and
 * configuration changes are deliberately not exposed.
 */

export type GitOperationErrorCode =
  | 'git-not-repository'
  | 'git-unavailable'
  | 'git-invalid-argument'
  | 'git-nothing-to-commit'
  | 'git-dirty-worktree'
  | 'git-branch-not-found'
  | 'git-branch-exists'
  | 'git-commit-not-found'
  | 'git-timeout'
  | 'git-command-failed';

/** Error with a stable code; its message is safe to show to the model and the user. */
export class GitOperationError extends Error {
  readonly code: GitOperationErrorCode;

  constructor(code: GitOperationErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'GitOperationError';
    this.code = code;
  }
}

/** Where and how a Git command runs. */
export interface GitRunOptions {
  /** Project folder; commands never run elsewhere. */
  readonly cwd: string;
  /** Base environment before filtering; defaults to `process.env`. */
  readonly environment?: (() => NodeJS.ProcessEnv | Promise<NodeJS.ProcessEnv>) | undefined;
  readonly signal?: AbortSignal | undefined;
  /** Milliseconds before a read command is stopped. */
  readonly timeoutMs?: number | undefined;
  /** Milliseconds before a command that runs Git hooks is stopped. */
  readonly hookTimeoutMs?: number | undefined;
  /** Bytes of output kept per command. */
  readonly maxOutputBytes?: number | undefined;
}

export const defaultGitTimeoutMs = 30_000;
export const defaultGitHookTimeoutMs = 120_000;
export const defaultGitMaxOutputBytes = 128 * 1024;

/**
 * Configuration forced on every command. `core.fsmonitor` and `core.pager`
 * come from the repository's own config and could otherwise start programs
 * during read-only commands.
 */
const fixedConfigArguments: readonly string[] = [
  '-c',
  'core.pager=cat',
  '-c',
  'core.fsmonitor=false',
  '-c',
  'core.quotepath=false',
  '-c',
  'color.ui=never',
  '--literal-pathspecs',
  '--no-optional-locks',
];

interface GitResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
  /** True when stdout was longer than the cap and was cut. */
  readonly truncated: boolean;
}

/**
 * Builds the environment of a Git child: the command-tool filter (no secrets,
 * no WEAVE_*), without any inherited `GIT_*` redirection such as `GIT_DIR`.
 */
export function buildGitEnvironment(base: NodeJS.ProcessEnv): Record<string, string> {
  const filtered = filterCommandEnvironment(base);
  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries(filtered)) {
    if (!/^GIT_/i.test(name)) {
      result[name] = value;
    }
  }
  return {
    ...result,
    GIT_TERMINAL_PROMPT: '0',
    GIT_PAGER: 'cat',
    GIT_EDITOR: 'true',
    GIT_ASKPASS: 'true',
    LC_MESSAGES: 'C',
    LANGUAGE: 'C',
  };
}

function truncateUtf8(text: string, maxBytes: number): { text: string; truncated: boolean } {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) {
    return { text, truncated: false };
  }
  let end = Math.min(text.length, maxBytes);
  while (end > 0 && Buffer.byteLength(text.slice(0, end), 'utf8') > maxBytes) {
    end = Math.floor(end * 0.9);
  }
  // Do not leave half of a surrogate pair at the end.
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) {
    end -= 1;
  }
  return { text: text.slice(0, end), truncated: true };
}

/**
 * Runs `git <args>` and returns its result without interpreting the exit code.
 * Rejects with `GitOperationError` when Git cannot start or runs out of time.
 */
export async function runGit(
  options: GitRunOptions,
  args: readonly string[],
  settings: { readonly runsHooks?: boolean } = {},
): Promise<GitResult> {
  const base = options.environment === undefined ? process.env : await options.environment();
  const timeout =
    settings.runsHooks === true
      ? (options.hookTimeoutMs ?? defaultGitHookTimeoutMs)
      : (options.timeoutMs ?? defaultGitTimeoutMs);
  const cap = options.maxOutputBytes ?? defaultGitMaxOutputBytes;
  options.signal?.throwIfAborted();
  const isWindows = process.platform === 'win32';
  return new Promise<GitResult>((resolve, reject) => {
    let timedOut = false;
    let settled = false;
    let stdout = '';
    let stderr = '';
    let stdoutBytes = 0;
    let overflow = false;
    // spawn (not execFile) so the process can run in its own group: a timeout
    // then also stops hooks and their children, which would otherwise keep the
    // output pipes open. No shell is involved.
    const child = spawn('git', [...fixedConfigArguments, ...args], {
      cwd: options.cwd,
      env: buildGitEnvironment(base),
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: !isWindows,
      windowsHide: true,
    });
    const stop = (): void => {
      if (child.pid === undefined) {
        return;
      }
      try {
        if (isWindows) {
          child.kill('SIGKILL');
        } else {
          process.kill(-child.pid, 'SIGKILL');
        }
      } catch {
        child.kill('SIGKILL');
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, timeout);
    options.signal?.addEventListener('abort', stop, { once: true });
    const finish = (settle: () => void): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', stop);
      settle();
    };

    const stdoutDecoder = new TextDecoder();
    const stderrDecoder = new TextDecoder();
    child.stdout.on('data', (chunk: Buffer) => {
      // Keep reading past the cap so Git does not block, but stop buffering.
      if (stdoutBytes <= cap) {
        stdout += stdoutDecoder.decode(chunk, { stream: true });
      } else {
        overflow = true;
      }
      stdoutBytes += chunk.length;
    });
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < 16 * 1024) {
        stderr += stderrDecoder.decode(chunk, { stream: true });
      }
    });
    child.once('error', (error: NodeJS.ErrnoException) => {
      finish(() => {
        reject(
          error.code === 'ENOENT'
            ? new GitOperationError('git-unavailable', '找不到 git 可执行文件，请先安装 Git', {
                cause: error,
              })
            : new GitOperationError('git-unavailable', `无法启动 git：${error.message}`, {
                cause: error,
              }),
        );
      });
    });
    child.once('close', (code) => {
      finish(() => {
        if (options.signal?.aborted === true) {
          reject(options.signal.reason ?? new DOMException('Aborted', 'AbortError'));
          return;
        }
        if (timedOut) {
          reject(
            new GitOperationError(
              'git-timeout',
              `git ${args[0] ?? ''} 超过 ${Math.round(timeout / 1000)} 秒未完成，已终止`,
            ),
          );
          return;
        }
        const cut = truncateUtf8(stdout, cap);
        resolve({
          stdout: cut.text,
          stderr: truncateUtf8(stderr, 8 * 1024).text,
          exitCode: code ?? 1,
          truncated: cut.truncated || overflow,
        });
      });
    });
  });
}

/** Message of a failed Git command: its stderr, or stdout when stderr is empty. */
function failureMessage(args: readonly string[], result: GitResult): string {
  const text = (result.stderr.trim() || result.stdout.trim()).slice(0, 2000);
  return `git ${args[0] ?? ''} 失败（退出码 ${result.exitCode}）${text === '' ? '' : `：${text}`}`;
}

async function runChecked(
  options: GitRunOptions,
  args: readonly string[],
  settings?: { readonly runsHooks?: boolean },
): Promise<GitResult> {
  const result = await runGit(options, args, settings);
  if (result.exitCode !== 0) {
    throw new GitOperationError('git-command-failed', failureMessage(args, result));
  }
  return result;
}

/** Throws `git-not-repository` unless `cwd` is inside a Git work tree. */
export async function assertGitRepository(options: GitRunOptions): Promise<void> {
  const result = await runGit(options, ['rev-parse', '--is-inside-work-tree']);
  if (result.exitCode !== 0 || result.stdout.trim() !== 'true') {
    throw new GitOperationError('git-not-repository', '项目文件夹不是 Git 仓库');
  }
}

/** Whether the project folder is inside a Git work tree. */
export async function isGitRepository(options: GitRunOptions): Promise<boolean> {
  try {
    await assertGitRepository(options);
    return true;
  } catch (error: unknown) {
    if (error instanceof GitOperationError && error.code === 'git-not-repository') {
      return false;
    }
    throw error;
  }
}

// ---------------------------------------------------------------- arguments

const maxPathCount = 200;
const maxMessageLength = 10_000;
const maxBranchNameLength = 200;

/**
 * Validates and normalizes pathspecs given as project-relative paths.
 * Rejects options (leading `-`), absolute paths, `..` segments, NUL and empty
 * values. Returns `/`-separated paths.
 */
export function normalizeGitPaths(paths: readonly string[]): readonly string[] {
  if (paths.length > maxPathCount) {
    throw new GitOperationError('git-invalid-argument', `一次最多指定 ${maxPathCount} 个路径`);
  }
  return paths.map((raw) => {
    if (raw === '' || raw.includes('\0') || raw.includes('\n')) {
      throw new GitOperationError('git-invalid-argument', '路径不能为空或包含控制字符');
    }
    if (raw.startsWith('-')) {
      throw new GitOperationError('git-invalid-argument', `路径不能以 - 开头：${raw}`);
    }
    if (/^([/\\]|[A-Za-z]:[/\\])/.test(raw)) {
      throw new GitOperationError('git-invalid-argument', `路径必须相对项目文件夹：${raw}`);
    }
    const normalized = path.posix.normalize(raw.replace(/\\/g, '/'));
    if (normalized === '..' || normalized.startsWith('../')) {
      throw new GitOperationError('git-invalid-argument', `路径不能指向项目文件夹之外：${raw}`);
    }
    if (normalized === '.') {
      throw new GitOperationError('git-invalid-argument', '请列出具体文件，不要使用 "."');
    }
    return normalized;
  });
}

/** Validates a commit message. */
export function validateCommitMessage(message: string): string {
  const trimmed = message.trim();
  if (trimmed === '') {
    throw new GitOperationError('git-invalid-argument', '提交信息不能为空');
  }
  if (trimmed.length > maxMessageLength) {
    throw new GitOperationError(
      'git-invalid-argument',
      `提交信息不能超过 ${maxMessageLength} 个字符`,
    );
  }
  if (trimmed.includes('\0')) {
    throw new GitOperationError('git-invalid-argument', '提交信息不能包含 NUL');
  }
  return trimmed;
}

/**
 * Validates a branch name. Names starting with `-`, ref-format violations and
 * special characters are rejected before Git sees them.
 */
export async function validateBranchName(options: GitRunOptions, name: string): Promise<string> {
  if (
    name === '' ||
    name.length > maxBranchNameLength ||
    name.startsWith('-') ||
    !/^[A-Za-z0-9_][A-Za-z0-9._/@+-]*$/.test(name) ||
    name.includes('..') ||
    name.includes('//') ||
    name.endsWith('/') ||
    name.endsWith('.') ||
    name.endsWith('.lock') ||
    name === 'HEAD'
  ) {
    throw new GitOperationError('git-invalid-argument', `分支名不合法：${name.slice(0, 80)}`);
  }
  const check = await runGit(options, ['check-ref-format', '--branch', name]);
  if (check.exitCode !== 0) {
    throw new GitOperationError('git-invalid-argument', `分支名不合法：${name}`);
  }
  return name;
}

// ------------------------------------------------------------------- status

/** One changed path. */
export interface GitStatusEntry {
  /** Path relative to the repository root. */
  readonly path: string;
  /** Set for renames and copies: the previous path. */
  readonly originalPath?: string | undefined;
  /** Staged state letter (`.` for none): M, A, D, R, C, T, U. */
  readonly index: string;
  /** Working-tree state letter (`.` for none); `?` marks untracked. */
  readonly workTree: string;
  readonly kind: 'changed' | 'untracked' | 'conflicted';
}

export interface GitStatus {
  /** Current branch; `null` when HEAD is detached. */
  readonly branch: string | null;
  /** Commit id of HEAD; `null` before the first commit. */
  readonly head: string | null;
  readonly upstream: string | null;
  readonly ahead: number;
  readonly behind: number;
  readonly entries: readonly GitStatusEntry[];
}

/** Parses `git status --porcelain=v2 --branch -z`. */
export function parseGitStatus(output: string): GitStatus {
  let branch: string | null = null;
  let head: string | null = null;
  let upstream: string | null = null;
  let ahead = 0;
  let behind = 0;
  const entries: GitStatusEntry[] = [];
  const records = output.split('\0');
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index] ?? '';
    if (record === '') {
      continue;
    }
    if (record.startsWith('# ')) {
      const [key, ...rest] = record.slice(2).split(' ');
      const value = rest.join(' ');
      if (key === 'branch.oid') {
        head = value === '(initial)' ? null : value;
      } else if (key === 'branch.head') {
        branch = value === '(detached)' ? null : value;
      } else if (key === 'branch.upstream') {
        upstream = value;
      } else if (key === 'branch.ab') {
        const match = /^\+(\d+) -(\d+)$/.exec(value);
        if (match !== null) {
          ahead = Number(match[1]);
          behind = Number(match[2]);
        }
      }
      continue;
    }
    const kind = record[0];
    if (kind === '1') {
      const fields = record.split(' ');
      const xy = fields[1] ?? '..';
      entries.push({
        path: fields.slice(8).join(' '),
        index: xy[0] ?? '.',
        workTree: xy[1] ?? '.',
        kind: 'changed',
      });
    } else if (kind === '2') {
      const fields = record.split(' ');
      const xy = fields[1] ?? '..';
      const originalPath = records[index + 1];
      index += 1;
      entries.push({
        path: fields.slice(9).join(' '),
        ...(originalPath === undefined || originalPath === '' ? {} : { originalPath }),
        index: xy[0] ?? '.',
        workTree: xy[1] ?? '.',
        kind: 'changed',
      });
    } else if (kind === 'u') {
      const fields = record.split(' ');
      const xy = fields[1] ?? 'UU';
      entries.push({
        path: fields.slice(10).join(' '),
        index: xy[0] ?? 'U',
        workTree: xy[1] ?? 'U',
        kind: 'conflicted',
      });
    } else if (kind === '?') {
      entries.push({ path: record.slice(2), index: '.', workTree: '?', kind: 'untracked' });
    }
  }
  return { branch, head, upstream, ahead, behind, entries };
}

/** Reads branch, upstream and changed files. */
export async function readGitStatus(
  options: GitRunOptions,
  paths?: readonly string[],
): Promise<GitStatus> {
  await assertGitRepository(options);
  const pathspec =
    paths === undefined || paths.length === 0 ? [] : ['--', ...normalizeGitPaths(paths)];
  const result = await runChecked(options, [
    'status',
    '--porcelain=v2',
    '--branch',
    '-z',
    '--untracked-files=all',
    ...pathspec,
  ]);
  return parseGitStatus(result.stdout);
}

/** Two-letter status code: staged and working-tree state, or `??` for untracked. */
export function gitEntryCode(entry: GitStatusEntry): string {
  return entry.kind === 'untracked' ? '??' : `${entry.index}${entry.workTree}`;
}

/** One-line description of a status entry for model-facing text. */
export function describeGitEntry(entry: GitStatusEntry): string {
  if (entry.kind === 'untracked') {
    return `?? ${entry.path}`;
  }
  const code = `${entry.index === '.' ? ' ' : entry.index}${entry.workTree === '.' ? ' ' : entry.workTree}`;
  return entry.originalPath === undefined
    ? `${code} ${entry.path}`
    : `${code} ${entry.originalPath} -> ${entry.path}`;
}

/** Text form of a status, for the `git_status` tool. */
export function formatGitStatus(status: GitStatus, maxEntries = 500): string {
  const lines = [
    `分支：${status.branch ?? '（分离的 HEAD）'}${status.head === null ? '（还没有提交）' : ''}`,
  ];
  if (status.upstream !== null) {
    lines.push(`上游：${status.upstream}（领先 ${status.ahead}，落后 ${status.behind}）`);
  } else {
    lines.push('上游：无');
  }
  if (status.entries.length === 0) {
    lines.push('工作区干净，没有改动。');
  } else {
    lines.push(`改动（${status.entries.length} 个，前两列是暂存区与工作区状态）：`);
    for (const entry of status.entries.slice(0, maxEntries)) {
      lines.push(describeGitEntry(entry));
    }
    if (status.entries.length > maxEntries) {
      lines.push(`…省略 ${status.entries.length - maxEntries} 个`);
    }
  }
  return lines.join('\n');
}

// --------------------------------------------------------------------- diff

export interface GitDiffOptions {
  readonly staged?: boolean | undefined;
  readonly stat?: boolean | undefined;
  readonly paths?: readonly string[] | undefined;
}

/** `git diff` of the working tree or the index, without external programs. */
export async function readGitDiff(
  options: GitRunOptions,
  input: GitDiffOptions = {},
): Promise<string> {
  await assertGitRepository(options);
  const paths = input.paths === undefined ? [] : normalizeGitPaths(input.paths);
  const result = await runChecked(options, [
    'diff',
    '--no-color',
    '--no-ext-diff',
    '--no-textconv',
    ...(input.staged === true ? ['--cached'] : []),
    ...(input.stat === true ? ['--stat'] : []),
    ...(paths.length === 0 ? [] : ['--', ...paths]),
  ]);
  const body = result.stdout === '' ? '（没有差异）' : result.stdout;
  return result.truncated ? `${body}\n…输出过长，已截断` : body;
}

// ---------------------------------------------------------------------- log

export interface GitLogOptions {
  readonly limit?: number | undefined;
  readonly paths?: readonly string[] | undefined;
}

export const defaultGitLogLimit = 20;
export const maxGitLogLimit = 100;

/** Recent commits, one per line: short id, date, author, subject. */
export async function readGitLog(
  options: GitRunOptions,
  input: GitLogOptions = {},
): Promise<string> {
  await assertGitRepository(options);
  const limit = Math.min(input.limit ?? defaultGitLogLimit, maxGitLogLimit);
  const paths = input.paths === undefined ? [] : normalizeGitPaths(input.paths);
  const head = await runGit(options, ['rev-parse', '--verify', '--quiet', 'HEAD']);
  if (head.exitCode !== 0) {
    return '（还没有提交）';
  }
  const result = await runChecked(options, [
    'log',
    `--max-count=${limit}`,
    '--no-color',
    '--no-show-signature',
    '--date=short',
    '--format=%h %ad %an  %s',
    ...(paths.length === 0 ? [] : ['--', ...paths]),
  ]);
  const body = result.stdout.trimEnd() === '' ? '（没有匹配的提交）' : result.stdout.trimEnd();
  return result.truncated ? `${body}\n…输出过长，已截断` : body;
}

// ------------------------------------------------------------------- commit

export interface GitCommitInput {
  readonly message: string;
  /** Project-relative paths to commit; omitted means every change. */
  readonly paths?: readonly string[] | undefined;
}

export interface GitCommitResult {
  readonly commit: string;
  readonly summary: string;
  readonly branch: string | null;
}

/**
 * Stages and commits. With `paths` only those paths are staged and committed
 * (`git commit -- <paths>`); without, all changes under the folder. Git hooks
 * run, so this is protected by Approval for the Agent. `--no-verify` and
 * `--amend` are never passed.
 */
export async function commitGit(
  options: GitRunOptions,
  input: GitCommitInput,
): Promise<GitCommitResult> {
  const message = validateCommitMessage(input.message);
  const paths = input.paths === undefined ? [] : normalizeGitPaths(input.paths);
  await assertGitRepository(options);

  if (paths.length === 0) {
    await runChecked(options, ['add', '-A', '--', '.']);
  } else {
    // A path whose only change is already staged (for example `git rm`) no
    // longer exists in the work tree, so `git add` would reject it as an
    // unknown pathspec. Stage only the paths that still differ in the work tree.
    const pending = await readGitStatus(options, paths);
    const toStage = pending.entries.filter((entry) => entry.workTree !== '.').map((e) => e.path);
    if (toStage.length > 0) {
      await runChecked(options, ['add', '-A', '--', ...toStage]);
    }
  }
  const staged = await runGit(options, [
    'diff',
    '--cached',
    '--quiet',
    '--no-ext-diff',
    ...(paths.length === 0 ? [] : ['--', ...paths]),
  ]);
  if (staged.exitCode === 0) {
    throw new GitOperationError('git-nothing-to-commit', '没有可提交的改动');
  }
  await runChecked(
    options,
    ['commit', '--no-gpg-sign', '-m', message, ...(paths.length === 0 ? [] : ['--', ...paths])],
    { runsHooks: true },
  );
  const status = await readGitStatus(options);
  const commit = (await runChecked(options, ['rev-parse', '--short', 'HEAD'])).stdout.trim();
  const summary = (
    await runChecked(options, ['log', '-1', '--no-color', '--format=%s'])
  ).stdout.trim();
  return { commit, summary, branch: status.branch };
}

// ----------------------------------------------------------------- branches

async function branchExists(options: GitRunOptions, name: string): Promise<boolean> {
  const result = await runGit(options, ['show-ref', '--verify', '--quiet', `refs/heads/${name}`]);
  return result.exitCode === 0;
}

/** Creates a branch at HEAD and switches to it. */
export async function createGitBranch(options: GitRunOptions, name: string): Promise<string> {
  await assertGitRepository(options);
  const valid = await validateBranchName(options, name);
  if (await branchExists(options, valid)) {
    throw new GitOperationError('git-branch-exists', `分支已存在：${valid}`);
  }
  await runChecked(options, ['checkout', '-b', valid], { runsHooks: true });
  return valid;
}

/** Switches to an existing local branch; refuses with uncommitted tracked changes. */
export async function switchGitBranch(options: GitRunOptions, name: string): Promise<string> {
  await assertGitRepository(options);
  const valid = await validateBranchName(options, name);
  if (!(await branchExists(options, valid))) {
    throw new GitOperationError('git-branch-not-found', `本地没有分支：${valid}`);
  }
  const status = await readGitStatus(options);
  if (status.entries.some((entry) => entry.kind !== 'untracked')) {
    throw new GitOperationError(
      'git-dirty-worktree',
      '工作区有未提交的改动，请先提交或处理后再切换分支',
    );
  }
  await runChecked(options, ['checkout', valid, '--'], { runsHooks: true });
  return valid;
}
