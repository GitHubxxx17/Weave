import { mkdir, readdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { devNull } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { GitOperationError, runGit, type GitRunOptions } from '@weave/runtime';
import { projectSession, type SessionEventStore } from '@weave/session';
import { z } from 'zod';

/** Worktrees one Project may hold at the same time. */
export const maxTaskWorktreesPerProject = 8;
const maxListedFiles = 50;
const maxDiffStatBytes = 4096;

export type TaskWorktreeErrorCode =
  | 'worktree-not-git'
  | 'worktree-no-commits'
  | 'worktree-limit'
  | 'worktree-create-failed'
  | 'worktree-not-found'
  | 'worktree-command-failed';

/** Error with a stable code. The message is safe to show to the model and the user. */
export class TaskWorktreeError extends Error {
  constructor(
    readonly code: TaskWorktreeErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'TaskWorktreeError';
  }
}

const idPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const metaSchema = z.strictObject({
  version: z.literal(1),
  taskId: z.string().regex(idPattern),
  rootSessionId: z.string().min(1).max(240),
  projectId: z.string().regex(idPattern),
  /** Top level of the Git repository the worktree was made from. */
  repoRoot: z.string().min(1),
  /** Project folder relative to the repository top level, `/` separated; empty at the top. */
  subdirectory: z.string(),
  branch: z.string().min(1),
  /** Commit the worktree started from. */
  base: z.string().regex(/^[0-9a-f]{40,64}$/),
  createdAt: z.iso.datetime(),
});
export type TaskWorktreeMeta = z.infer<typeof metaSchema>;

export interface TaskWorktree {
  readonly meta: TaskWorktreeMeta;
  /** Top level of the worktree. */
  readonly path: string;
  /** Where the child's workspace tools run: the Project folder's counterpart in the worktree. */
  readonly workspaceRoot: string;
}

export interface TaskWorktreeFile {
  readonly path: string;
  /** `added`, `modified`, `deleted`, `renamed` or `other`. */
  readonly status: string;
}

export interface TaskWorktreeChanges {
  readonly taskId: string;
  readonly branch: string;
  readonly files: readonly TaskWorktreeFile[];
  readonly filesTruncated: boolean;
  readonly diffStat: string;
}

export interface TaskWorktreeUsage {
  readonly projectId: string;
  readonly taskId: string;
  readonly path: string;
  readonly branch: string;
  readonly sizeBytes: number;
}

export interface TaskWorktreeManager {
  readonly directory: string;
  create(input: {
    readonly projectId: string;
    readonly rootSessionId: string;
    readonly taskId: string;
    readonly projectRoot: string;
    readonly signal?: AbortSignal | undefined;
  }): Promise<TaskWorktree>;
  get(projectId: string, taskId: string): Promise<TaskWorktree | undefined>;
  list(): Promise<readonly TaskWorktree[]>;
  /** Lists the files that differ from the starting commit and their `diff --stat`. */
  changes(worktree: TaskWorktree, signal?: AbortSignal): Promise<TaskWorktreeChanges>;
  /** Removes the worktree, its branch and its record. Missing parts are ignored. */
  remove(projectId: string, taskId: string): Promise<void>;
  removeForRootSession(rootSessionId: string): Promise<void>;
  /** Removes worktrees `isLive` rejects and directories without a record. */
  reconcile(isLive: (meta: TaskWorktreeMeta) => Promise<boolean>): Promise<readonly string[]>;
  /** Sizes of the worktrees on disk, for the storage page. */
  usage(): Promise<readonly TaskWorktreeUsage[]>;
}

function safeId(value: string): string {
  if (!idPattern.test(value)) throw new TaskWorktreeError('worktree-not-found', 'Invalid id');
  return value;
}

function gitFailure(action: string, error: unknown): TaskWorktreeError {
  const detail = error instanceof GitOperationError ? error.message : '';
  return new TaskWorktreeError(
    'worktree-command-failed',
    `${action}失败${detail === '' ? '' : `：${detail}`}`,
    { cause: error },
  );
}

function statusName(code: string): string {
  switch (code[0]) {
    case 'A':
      return 'added';
    case 'M':
    case 'T':
      return 'modified';
    case 'D':
      return 'deleted';
    case 'R':
    case 'C':
      return 'renamed';
    default:
      return 'other';
  }
}

async function directorySize(root: string): Promise<number> {
  let total = 0;
  const pending = [root];
  while (pending.length > 0) {
    const directory = pending.pop()!;
    let names: string[];
    try {
      names = await readdir(directory);
    } catch {
      continue;
    }
    for (const name of names) {
      const child = join(directory, name);
      try {
        const info = await stat(child);
        if (info.isDirectory()) pending.push(child);
        else total += info.size;
      } catch {
        // Removed while scanning.
      }
    }
  }
  return total;
}

export function createTaskWorktreeManager(options: {
  /** `<dataDirectory>/worktrees`. */
  readonly directory: string;
  readonly environment?: GitRunOptions['environment'];
}): TaskWorktreeManager {
  const directory = resolve(options.directory);
  const git = (cwd: string, signal?: AbortSignal | undefined): GitRunOptions => ({
    cwd,
    ...(options.environment === undefined ? {} : { environment: options.environment }),
    ...(signal === undefined ? {} : { signal }),
  });
  const projectDirectory = (projectId: string) => join(directory, safeId(projectId));
  const worktreePath = (projectId: string, taskId: string) =>
    join(projectDirectory(projectId), safeId(taskId));
  const metaPath = (projectId: string, taskId: string) => `${worktreePath(projectId, taskId)}.json`;

  async function readMeta(file: string): Promise<TaskWorktreeMeta | undefined> {
    try {
      return metaSchema.parse(JSON.parse(await readFile(file, 'utf8')));
    } catch {
      return undefined;
    }
  }

  function toWorktree(meta: TaskWorktreeMeta): TaskWorktree {
    const path = worktreePath(meta.projectId, meta.taskId);
    return {
      meta,
      path,
      workspaceRoot: meta.subdirectory === '' ? path : join(path, ...meta.subdirectory.split('/')),
    };
  }

  async function listMetas(projectId?: string): Promise<TaskWorktreeMeta[]> {
    const projects =
      projectId === undefined
        ? await readdir(directory).catch(() => [] as string[])
        : [safeId(projectId)];
    const result: TaskWorktreeMeta[] = [];
    for (const project of projects) {
      if (!idPattern.test(project)) continue;
      const names = await readdir(join(directory, project)).catch(() => [] as string[]);
      for (const name of names) {
        if (!name.endsWith('.json')) continue;
        const meta = await readMeta(join(directory, project, name));
        if (meta !== undefined && meta.projectId === project && `${meta.taskId}.json` === name)
          result.push(meta);
      }
    }
    return result;
  }

  async function removeParts(meta: TaskWorktreeMeta): Promise<void> {
    const path = worktreePath(meta.projectId, meta.taskId);
    const cwd = await stat(meta.repoRoot).then(
      () => meta.repoRoot,
      () => undefined,
    );
    if (cwd !== undefined) {
      await runGit(git(cwd), ['worktree', 'remove', '--force', path]).catch(() => undefined);
    }
    await rm(path, { recursive: true, force: true });
    if (cwd !== undefined) {
      await runGit(git(cwd), ['worktree', 'prune']).catch(() => undefined);
      await runGit(git(cwd), ['branch', '-D', meta.branch]).catch(() => undefined);
    }
    await rm(metaPath(meta.projectId, meta.taskId), { force: true });
  }

  return {
    directory,

    async create({ projectId, rootSessionId, taskId, projectRoot, signal }) {
      const path = worktreePath(projectId, taskId);
      let repoRoot: string;
      let subdirectory: string;
      let base: string;
      try {
        const top = await runGit(git(projectRoot, signal), ['rev-parse', '--show-toplevel']);
        if (top.exitCode !== 0 || top.stdout.trim() === '')
          throw new TaskWorktreeError(
            'worktree-not-git',
            '项目文件夹不是 Git 仓库，无法使用 worktree 隔离；请改用 isolation "shared"',
          );
        repoRoot = await realpath(top.stdout.trim());
        const prefix = await runGit(git(projectRoot, signal), ['rev-parse', '--show-prefix']);
        subdirectory = prefix.stdout.trim().replace(/\/+$/, '');
        const head = await runGit(git(projectRoot, signal), [
          'rev-parse',
          '--verify',
          '--quiet',
          'HEAD^{commit}',
        ]);
        if (head.exitCode !== 0 || !/^[0-9a-f]{40,64}$/.test(head.stdout.trim()))
          throw new TaskWorktreeError(
            'worktree-no-commits',
            '项目的 Git 仓库还没有任何提交，无法使用 worktree 隔离；请先提交一次，或改用 isolation "shared"',
          );
        base = head.stdout.trim();
      } catch (error) {
        if (error instanceof TaskWorktreeError) throw error;
        if (error instanceof GitOperationError)
          throw new TaskWorktreeError('worktree-not-git', error.message, { cause: error });
        throw error;
      }
      const existing = await listMetas(projectId);
      if (existing.length >= maxTaskWorktreesPerProject)
        throw new TaskWorktreeError(
          'worktree-limit',
          `此项目已有 ${existing.length} 个子任务 worktree，上限为 ${maxTaskWorktreesPerProject}；请先应用或丢弃已完成子任务的改动`,
        );
      const branch = `weave/task-${taskId.slice(0, 8)}`;
      const meta: TaskWorktreeMeta = {
        version: 1,
        taskId,
        rootSessionId,
        projectId,
        repoRoot,
        subdirectory,
        branch,
        base,
        createdAt: new Date().toISOString(),
      };
      await mkdir(projectDirectory(projectId), { recursive: true });
      try {
        // Hooks are switched off so that creating the worktree never runs user programs.
        const added = await runGit(git(repoRoot, signal), [
          '-c',
          `core.hooksPath=${devNull}`,
          'worktree',
          'add',
          '--no-track',
          '-b',
          branch,
          path,
          base,
        ]);
        if (added.exitCode !== 0)
          throw new TaskWorktreeError(
            'worktree-create-failed',
            `创建 worktree 失败：${(added.stderr || added.stdout).trim().slice(0, 500)}`,
          );
        const real = await realpath(path);
        if (real !== path && !real.startsWith(`${await realpath(directory)}${sep}`))
          throw new TaskWorktreeError('worktree-create-failed', 'worktree 位置无效');
        await writeFile(`${metaPath(projectId, taskId)}.tmp`, JSON.stringify(meta), 'utf8');
        await rename(`${metaPath(projectId, taskId)}.tmp`, metaPath(projectId, taskId));
      } catch (error) {
        await removeParts(meta).catch(() => undefined);
        if (error instanceof TaskWorktreeError) throw error;
        if (error instanceof GitOperationError)
          throw new TaskWorktreeError('worktree-create-failed', error.message, { cause: error });
        throw error;
      }
      const worktree = toWorktree(meta);
      // The child's tools run in the real path so that the workspace root has no symbolic links.
      return { ...worktree, workspaceRoot: await realpath(worktree.workspaceRoot) };
    },

    async get(projectId, taskId) {
      const meta = await readMeta(metaPath(projectId, taskId));
      if (meta === undefined) return undefined;
      const worktree = toWorktree(meta);
      try {
        return { ...worktree, workspaceRoot: await realpath(worktree.workspaceRoot) };
      } catch {
        return undefined;
      }
    },

    async list() {
      return (await listMetas()).map(toWorktree);
    },

    async changes(worktree, signal) {
      const options = git(worktree.path, signal);
      try {
        // Intent-to-add makes new files part of the diff without staging their content.
        await runGit(options, ['add', '-N', '--', '.']);
        const names = await runGit(options, [
          'diff',
          '--name-status',
          '-z',
          '--no-renames',
          worktree.meta.base,
        ]);
        if (names.exitCode !== 0)
          throw new TaskWorktreeError('worktree-command-failed', '读取改动失败');
        const parts = names.stdout.split('\0').filter((part) => part !== '');
        const files: TaskWorktreeFile[] = [];
        for (let index = 0; index + 1 < parts.length; index += 2)
          files.push({ path: parts[index + 1]!, status: statusName(parts[index]!) });
        const stat = await runGit(options, [
          'diff',
          '--stat',
          '--no-color',
          '--no-renames',
          worktree.meta.base,
        ]);
        const diffStat = stat.stdout.slice(0, maxDiffStatBytes);
        return {
          taskId: worktree.meta.taskId,
          branch: worktree.meta.branch,
          files: files.slice(0, maxListedFiles),
          filesTruncated: files.length > maxListedFiles,
          diffStat,
        };
      } catch (error) {
        if (error instanceof TaskWorktreeError) throw error;
        throw gitFailure('读取子任务改动', error);
      }
    },

    async remove(projectId, taskId) {
      const meta = await readMeta(metaPath(projectId, taskId));
      if (meta === undefined) {
        await rm(worktreePath(projectId, taskId), { recursive: true, force: true });
        return;
      }
      await removeParts(meta);
    },

    async removeForRootSession(rootSessionId) {
      for (const meta of await listMetas()) {
        if (meta.rootSessionId === rootSessionId) await removeParts(meta);
      }
    },

    async reconcile(isLive) {
      const removed: string[] = [];
      const known = new Set<string>();
      for (const meta of await listMetas()) {
        known.add(worktreePath(meta.projectId, meta.taskId));
        let live: boolean;
        try {
          live = await isLive(meta);
        } catch {
          // Keep what cannot be checked.
          continue;
        }
        if (!live) {
          await removeParts(meta);
          removed.push(meta.taskId);
        }
      }
      const projects = await readdir(directory).catch(() => [] as string[]);
      for (const project of projects) {
        if (!idPattern.test(project)) continue;
        for (const name of await readdir(join(directory, project)).catch(() => [] as string[])) {
          const entry = join(directory, project, name);
          if (name.endsWith('.json') || known.has(entry)) continue;
          // A directory without a record: the task never got accepted, or the record was lost.
          await rm(entry, { recursive: true, force: true });
          removed.push(name);
        }
        for (const name of await readdir(join(directory, project)).catch(() => [] as string[])) {
          if (name.endsWith('.tmp')) await rm(join(directory, project, name), { force: true });
        }
      }
      return removed;
    },

    async usage() {
      const result: TaskWorktreeUsage[] = [];
      for (const meta of await listMetas()) {
        const path = worktreePath(meta.projectId, meta.taskId);
        result.push({
          projectId: meta.projectId,
          taskId: meta.taskId,
          path,
          branch: meta.branch,
          sizeBytes: await directorySize(path),
        });
      }
      return result;
    },
  };
}

/**
 * Startup cleanup: removes worktrees whose task no longer exists, whose root Session was
 * deleted, or whose task never got past preparation, and directories without a record.
 */
export async function cleanTaskWorktrees(
  manager: TaskWorktreeManager,
  sessionStore: Pick<SessionEventStore, 'read'>,
): Promise<readonly string[]> {
  return manager.reconcile(async (meta) => {
    const events = await sessionStore.read(meta.rootSessionId);
    if (events.length === 0) return false;
    const projection = projectSession(events);
    if (projection.deletedAt !== undefined) return false;
    const task = projection.agentTasks?.tasks.find(({ taskId }) => taskId === meta.taskId);
    if (task === undefined) return false;
    return task.settled?.settlement.phase !== 'preparation';
  });
}
