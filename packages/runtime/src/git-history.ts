import {
  GitOperationError,
  assertGitRepository,
  normalizeGitPaths,
  runGit,
  type GitRunOptions,
} from './git-operations.js';
import { resolveLexicalPath, toPosixPath } from './workspace-access.js';
import { createWorkspacePolicy } from './workspace-policy.js';

/**
 * Read-only commit history for the Studio Git panel. Every call goes through
 * `runGit` (no shell, filtered environment, timeout, output cap).
 */

export const defaultGitCommitLimit = 50;
export const maxGitCommitLimit = 200;
export const maxGitCommitFiles = 1000;
/** Bytes kept per side of a single-file commit diff. */
export const maxGitCommitFileBytes = 1024 * 1024;

const fieldSeparator = '\x1f';
const recordSeparator = '\x1e';
const logOutputBytes = 1024 * 1024;

/** One commit of the history list. */
export interface GitCommit {
  readonly sha: string;
  readonly shortSha: string;
  readonly subject: string;
  readonly authorName: string;
  readonly authorEmail: string;
  /** Author date, ISO 8601 in UTC. */
  readonly authoredAt: string;
  /** Decorations: `HEAD`, local branches, remote branches (`origin/main`) and tags. */
  readonly refs: readonly GitCommitRef[];
}

/** One decoration of a commit. `HEAD` has kind `head`. */
export interface GitCommitRef {
  readonly name: string;
  readonly kind: 'head' | 'branch' | 'remote' | 'tag';
}

export interface GitCommitsInput {
  readonly limit?: number | undefined;
  readonly skip?: number | undefined;
}

export type GitCommitFileStatus = 'A' | 'M' | 'D' | 'R' | 'C' | 'T';

/** One path changed by a commit, relative to the project folder. */
export interface GitCommitFile {
  readonly status: GitCommitFileStatus;
  readonly path: string;
  readonly originalPath?: string | undefined;
}

export interface GitCommitFiles {
  readonly files: readonly GitCommitFile[];
  /** True when the commit changed more than `maxGitCommitFiles` paths. */
  readonly truncated: boolean;
}

/** Content of one file before and after a commit; `null` when absent on that side. */
export interface GitCommitFileContents {
  readonly oldContent: string | null;
  readonly newContent: string | null;
  /** True when either side was longer than `maxGitCommitFileBytes` and was cut. */
  readonly truncated: boolean;
}

function parseRefs(decoration: string): GitCommitRef[] {
  const refs: GitCommitRef[] = [];
  const add = (name: string, kind: GitCommitRef['kind']): void => {
    if (name !== '') refs.push({ name, kind });
  };
  for (const part of decoration.split(', ')) {
    const text = part.trim();
    if (text === '') continue;
    let ref = text;
    if (ref.startsWith('HEAD -> ')) {
      add('HEAD', 'head');
      ref = ref.slice('HEAD -> '.length);
    }
    if (ref === 'HEAD') {
      add('HEAD', 'head');
    } else if (ref.startsWith('tag: refs/tags/')) {
      add(ref.slice('tag: refs/tags/'.length), 'tag');
    } else if (ref.startsWith('refs/heads/')) {
      add(ref.slice('refs/heads/'.length), 'branch');
    } else if (ref.startsWith('refs/remotes/')) {
      const name = ref.slice('refs/remotes/'.length);
      // `origin/HEAD` only mirrors the remote's default branch.
      if (!name.endsWith('/HEAD')) add(name, 'remote');
    }
  }
  return refs.filter(
    (ref, index) =>
      refs.findIndex((other) => other.name === ref.name && other.kind === ref.kind) === index,
  );
}

/** Parses the `git log` output produced by `readGitCommits`. */
export function parseGitCommits(output: string, dropLast: boolean): GitCommit[] {
  const records = output.split(recordSeparator);
  // The text after the last separator is empty, or a record cut by the cap.
  records.pop();
  if (dropLast) records.pop();
  const commits: GitCommit[] = [];
  for (const record of records) {
    const fields = record.replace(/^\n+/, '').split(fieldSeparator);
    if (fields.length < 7) continue;
    const [sha = '', shortSha = ''] = fields;
    const [authorName = '', authorEmail = '', authoredRaw = '', decoration = ''] = fields.slice(-4);
    const subject = fields.slice(2, -4).join(fieldSeparator);
    const authoredAt = new Date(authoredRaw);
    if (!/^[0-9a-f]{7,64}$/i.test(sha) || Number.isNaN(authoredAt.getTime())) continue;
    commits.push({
      sha,
      shortSha,
      subject,
      authorName,
      authorEmail,
      authoredAt: authoredAt.toISOString(),
      refs: parseRefs(decoration),
    });
  }
  return commits;
}

/**
 * Commits reachable from HEAD, newest first. An empty repository (no commit
 * yet) yields an empty list.
 */
export async function readGitCommits(
  options: GitRunOptions,
  input: GitCommitsInput = {},
): Promise<GitCommit[]> {
  const { limit, skip } = validatePaging(input);
  return readCommitRange(options, limit, skip);
}

/** One page of commits plus whether older commits remain. */
export async function readGitCommitPage(
  options: GitRunOptions,
  input: GitCommitsInput = {},
): Promise<{ readonly commits: GitCommit[]; readonly hasMore: boolean }> {
  const { limit, skip } = validatePaging(input);
  // One extra commit tells whether another page exists.
  const fetched = await readCommitRange(options, limit + 1, skip);
  return { commits: fetched.slice(0, limit), hasMore: fetched.length > limit };
}

function validatePaging(input: GitCommitsInput): { limit: number; skip: number } {
  const limit = input.limit ?? defaultGitCommitLimit;
  const skip = input.skip ?? 0;
  if (!Number.isInteger(limit) || limit < 1 || limit > maxGitCommitLimit) {
    throw new GitOperationError(
      'git-invalid-argument',
      `limit 必须是 1 到 ${maxGitCommitLimit} 的整数`,
    );
  }
  if (!Number.isInteger(skip) || skip < 0) {
    throw new GitOperationError('git-invalid-argument', 'skip 必须是非负整数');
  }
  return { limit, skip };
}

async function readCommitRange(
  options: GitRunOptions,
  limit: number,
  skip: number,
): Promise<GitCommit[]> {
  await assertGitRepository(options);
  const head = await runGit(options, ['rev-parse', '--verify', '--quiet', 'HEAD']);
  if (head.exitCode !== 0) {
    return [];
  }
  const format = ['%H', '%h', '%s', '%an', '%ae', '%aI', '%D'].join('%x1f') + '%x1e';
  const result = await runGit({ ...options, maxOutputBytes: logOutputBytes }, [
    'log',
    `--max-count=${limit}`,
    `--skip=${skip}`,
    '--no-color',
    '--no-show-signature',
    '--decorate=full',
    `--format=${format}`,
    'HEAD',
    '--',
  ]);
  if (result.exitCode !== 0) {
    const text = (result.stderr.trim() || result.stdout.trim()).slice(0, 2000);
    throw new GitOperationError(
      'git-command-failed',
      `git log 失败（退出码 ${result.exitCode}）${text === '' ? '' : `：${text}`}`,
    );
  }
  return parseGitCommits(result.stdout, result.truncated);
}

/** Validates a commit id and confirms the repository has that commit. */
async function resolveCommit(options: GitRunOptions, sha: string): Promise<string> {
  if (!/^[0-9a-f]{7,40}$/i.test(sha)) {
    throw new GitOperationError('git-invalid-argument', '提交 id 必须是 7 到 40 位十六进制字符');
  }
  await assertGitRepository(options);
  const result = await runGit(options, ['rev-parse', '--verify', '--quiet', `${sha}^{commit}`]);
  const resolved = result.stdout.trim();
  if (result.exitCode !== 0 || resolved === '') {
    throw new GitOperationError('git-commit-not-found', `找不到提交：${sha.slice(0, 40)}`);
  }
  return resolved;
}

async function firstParent(options: GitRunOptions, commit: string): Promise<string | null> {
  const result = await runGit(options, ['rev-parse', '--verify', '--quiet', `${commit}^1`]);
  const parent = result.stdout.trim();
  return result.exitCode === 0 && parent !== '' ? parent : null;
}

/** Parses `git diff-tree --name-status -z` output. */
export function parseGitCommitFiles(output: string): GitCommitFiles {
  const tokens = output.split('\0');
  const files: GitCommitFile[] = [];
  let truncated = false;
  for (let index = 0; index < tokens.length;) {
    const code = tokens[index] ?? '';
    if (code === '') {
      index += 1;
      continue;
    }
    const letter = code[0] ?? '';
    const renamed = letter === 'R' || letter === 'C';
    const first = tokens[index + 1] ?? '';
    const second = tokens[index + 2] ?? '';
    index += renamed ? 3 : 2;
    if (!'AMDRCT'.includes(letter) || first === '') continue;
    if (files.length >= maxGitCommitFiles) {
      truncated = true;
      break;
    }
    files.push(
      renamed
        ? { status: letter as GitCommitFileStatus, path: second, originalPath: first }
        : { status: letter as GitCommitFileStatus, path: first },
    );
  }
  return { files, truncated };
}

/**
 * Paths a commit changed inside the project folder. A merge commit is compared
 * with its first parent; the first commit with the empty tree.
 */
export async function readGitCommitFiles(
  options: GitRunOptions,
  sha: string,
): Promise<GitCommitFiles> {
  const commit = await resolveCommit(options, sha);
  const parent = await firstParent(options, commit);
  const result = await runGit({ ...options, maxOutputBytes: logOutputBytes }, [
    'diff-tree',
    '-r',
    '-z',
    '--no-commit-id',
    '--name-status',
    '-M',
    '--relative',
    '--no-ext-diff',
    '--no-textconv',
    ...(parent === null ? ['--root', commit] : [parent, commit]),
    '--',
  ]);
  if (result.exitCode !== 0) {
    throw new GitOperationError(
      'git-command-failed',
      `git diff-tree 失败（退出码 ${result.exitCode}）`,
    );
  }
  const parsed = parseGitCommitFiles(result.stdout);
  return result.truncated ? { files: parsed.files, truncated: true } : parsed;
}

async function showAt(
  options: GitRunOptions,
  commit: string,
  posixPath: string,
): Promise<{ content: string | null; truncated: boolean }> {
  const result = await runGit({ ...options, maxOutputBytes: maxGitCommitFileBytes }, [
    'show',
    `${commit}:./${posixPath}`,
  ]);
  if (result.exitCode !== 0) {
    return { content: null, truncated: false };
  }
  return { content: result.stdout, truncated: result.truncated };
}

function relativeInFolder(options: GitRunOptions, filePath: string): string {
  const [normalized = ''] = normalizeGitPaths([filePath]);
  const policy = createWorkspacePolicy({ root: options.cwd });
  try {
    return toPosixPath(resolveLexicalPath(policy, normalized, 'read').relativePath);
  } catch {
    throw new GitOperationError(
      'git-invalid-argument',
      `路径不在项目文件夹内：${filePath.slice(0, 200)}`,
    );
  }
}

/**
 * One file's content in the first parent and in the commit. The path goes
 * through the Workspace path policy; a side where the file does not exist is
 * `null`. For a rename, `originalPath` names the file in the parent.
 */
export async function readGitCommitFileContents(
  options: GitRunOptions,
  sha: string,
  filePath: string,
  originalPath?: string,
): Promise<GitCommitFileContents> {
  const relative = relativeInFolder(options, filePath);
  const parentRelative =
    originalPath === undefined ? relative : relativeInFolder(options, originalPath);
  const commit = await resolveCommit(options, sha);
  const parent = await firstParent(options, commit);
  const after = await showAt(options, commit, relative);
  const before =
    parent === null
      ? { content: null, truncated: false }
      : await showAt(options, parent, parentRelative);
  return {
    oldContent: before.content,
    newContent: after.content,
    truncated: before.truncated || after.truncated,
  };
}
