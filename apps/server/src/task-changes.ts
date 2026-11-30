import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { NewSessionEvent } from '@weave/session';
import {
  GitOperationError,
  fileContentDigest,
  runGit,
  withWorkspaceMutation,
  workspaceFileIdentity,
  workspaceRootIdentity,
  type GitRunOptions,
} from '@weave/runtime';
import type { ProjectStore } from '@weave/workspace';
import {
  TaskWorktreeError,
  type TaskWorktree,
  type TaskWorktreeChanges,
  type TaskWorktreeFile,
  type TaskWorktreeManager,
} from './task-worktrees.js';

const maxPatchBytes = 32 * 1024 * 1024;
const maxDiffBytes = 256 * 1024;
const maxCaptureBytes = 1_000_000;

export type TaskChangesErrorCode =
  | 'task-changes-not-found'
  | 'task-changes-not-settled'
  | 'task-changes-conflict'
  | 'task-changes-unsupported'
  | 'task-changes-failed';

/** Error with a stable code. The message is safe to show to the model and the user. */
export class TaskChangesError extends Error {
  constructor(
    readonly code: TaskChangesErrorCode,
    message: string,
    readonly conflicts: readonly string[] = [],
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'TaskChangesError';
  }
}

export interface TaskChangesView extends TaskWorktreeChanges {
  /** Where the changes go when applied. */
  readonly projectId: string;
}

export interface TaskChangesDiff {
  readonly path: string;
  readonly diff: string;
  readonly truncated: boolean;
}

export interface TaskChangesApplied {
  readonly status: 'applied';
  readonly branch: string;
  readonly files: readonly TaskWorktreeFile[];
  readonly filesTruncated: boolean;
}

/** Where the safe-undo evidence of a tool-driven apply goes; the user's own apply has none. */
export interface TaskChangesCapture {
  readonly turnId: string;
  readonly toolCallId: string;
  /** Appends to the Session that owns the Turn. */
  append(events: readonly NewSessionEvent[]): Promise<void>;
}

export interface TaskChangesService {
  /** Whether the task has a worktree whose changes can still be applied or discarded. */
  list(rootSessionId: string, taskId: string, signal?: AbortSignal): Promise<TaskChangesView>;
  diff(
    rootSessionId: string,
    taskId: string,
    path: string,
    signal?: AbortSignal,
  ): Promise<TaskChangesDiff>;
  apply(
    rootSessionId: string,
    taskId: string,
    options?: { readonly capture?: TaskChangesCapture; readonly signal?: AbortSignal },
  ): Promise<TaskChangesApplied>;
  discard(rootSessionId: string, taskId: string): Promise<void>;
  /** Project-relative paths an apply would write, for approval and sensitive-path checks. */
  plannedPaths(rootSessionId: string, taskId: string): Promise<readonly string[]>;
}

export interface TaskChangesOptions {
  readonly manager: TaskWorktreeManager;
  readonly projectStore: Pick<ProjectStore, 'listProjects' | 'listSessionRefs'>;
  /** Whether the task has finished (any terminal status); `undefined` when unknown. */
  readonly taskSettled: (rootSessionId: string, taskId: string) => boolean | undefined;
  readonly environment?: GitRunOptions['environment'];
}

interface ProjectFolder {
  readonly projectId: string;
  readonly folderPath: string;
}

async function projectFolderOf(
  store: TaskChangesOptions['projectStore'],
  rootSessionId: string,
): Promise<ProjectFolder> {
  const matches: ProjectFolder[] = [];
  for (const project of await store.listProjects()) {
    const refs = await store.listSessionRefs(project.id);
    if (
      refs.some((ref) => ref.sessionId === rootSessionId && ref.projectId === project.id) &&
      project.folderPath !== undefined
    )
      matches.push({ projectId: project.id, folderPath: project.folderPath });
  }
  if (matches.length !== 1)
    throw new TaskChangesError('task-changes-not-found', '找不到这个会话所属项目的文件夹');
  return matches[0]!;
}

function notFound(): TaskChangesError {
  return new TaskChangesError('task-changes-not-found', '这个子任务没有可应用的 worktree 改动');
}

function projectRelative(worktree: TaskWorktree, path: string): string {
  const prefix = worktree.meta.subdirectory;
  return prefix === '' ? path : path.slice(prefix.length + 1);
}

function conflictPaths(stderr: string): string[] {
  const found = new Set<string>();
  for (const line of stderr.split('\n')) {
    const match =
      /^error: patch failed: (.+?):\d+$/.exec(line) ??
      /^error: (.+?): (?:patch does not apply|already exists in working directory|does not match index|No such file or directory|does not exist in index)/.exec(
        line,
      );
    if (match?.[1] !== undefined) found.add(match[1]);
  }
  return [...found];
}

function sizeLabel(bytes: number): string {
  return `${Math.round(bytes / 1024 / 1024)} MB`;
}

export function createTaskChangesService(options: TaskChangesOptions): TaskChangesService {
  const { manager } = options;
  const git = (cwd: string, signal?: AbortSignal | undefined, maxOutputBytes?: number) =>
    ({
      cwd,
      ...(options.environment === undefined ? {} : { environment: options.environment }),
      ...(signal === undefined ? {} : { signal }),
      ...(maxOutputBytes === undefined ? {} : { maxOutputBytes }),
    }) satisfies GitRunOptions;

  async function locate(rootSessionId: string, taskId: string) {
    const folder = await projectFolderOf(options.projectStore, rootSessionId);
    const worktree = await manager.get(folder.projectId, taskId).catch((error: unknown) => {
      if (error instanceof TaskWorktreeError) return undefined;
      throw error;
    });
    if (worktree === undefined || worktree.meta.rootSessionId !== rootSessionId) throw notFound();
    return { folder, worktree };
  }

  function requireSettled(rootSessionId: string, taskId: string): void {
    if (options.taskSettled(rootSessionId, taskId) !== true)
      throw new TaskChangesError(
        'task-changes-not-settled',
        '子任务还没有结束，结束后才能应用或丢弃它的改动',
      );
  }

  async function changesOf(worktree: TaskWorktree, signal?: AbortSignal) {
    try {
      return await manager.changes(worktree, signal);
    } catch (error) {
      if (error instanceof TaskWorktreeError)
        throw new TaskChangesError('task-changes-failed', error.message, [], { cause: error });
      throw error;
    }
  }

  async function patchOf(worktree: TaskWorktree, signal?: AbortSignal): Promise<string> {
    const subdirectory = worktree.meta.subdirectory;
    const result = await runGit(git(worktree.path, signal, maxPatchBytes), [
      'diff',
      '--binary',
      '--full-index',
      '--no-renames',
      worktree.meta.base,
      '--',
      subdirectory === '' ? '.' : subdirectory,
    ]);
    if (result.exitCode !== 0)
      throw new TaskChangesError('task-changes-failed', '无法生成子任务的改动补丁');
    if (result.truncated)
      throw new TaskChangesError(
        'task-changes-unsupported',
        `子任务的改动超过 ${sizeLabel(maxPatchBytes)}，无法在这里应用，请检查 worktree 里的文件`,
      );
    return result.stdout;
  }

  /** Everything the patch touches, from the patch itself rather than from the size-limited list. */
  async function allFiles(worktree: TaskWorktree, signal?: AbortSignal) {
    const subdirectory = worktree.meta.subdirectory;
    const names = await runGit(git(worktree.path, signal, maxPatchBytes), [
      'diff',
      '--name-status',
      '-z',
      '--no-renames',
      worktree.meta.base,
      '--',
      subdirectory === '' ? '.' : subdirectory,
    ]);
    if (names.exitCode !== 0)
      throw new TaskChangesError('task-changes-failed', '无法读取子任务的改动列表');
    const parts = names.stdout.split('\0').filter((part) => part !== '');
    const files: { path: string; status: 'A' | 'M' | 'D' | 'other' }[] = [];
    for (let index = 0; index + 1 < parts.length; index += 2) {
      const code = parts[index]![0];
      files.push({
        path: parts[index + 1]!,
        status: code === 'A' || code === 'M' || code === 'D' ? code : 'other',
      });
    }
    return files;
  }

  async function readCapturable(path: string): Promise<string | undefined> {
    try {
      const info = await stat(path);
      if (!info.isFile() || info.size > maxCaptureBytes) return undefined;
      return new TextDecoder('utf-8', { fatal: true }).decode(await readFile(path));
    } catch {
      return undefined;
    }
  }

  return {
    async list(rootSessionId, taskId, signal) {
      const { folder, worktree } = await locate(rootSessionId, taskId);
      return { ...(await changesOf(worktree, signal)), projectId: folder.projectId };
    },

    async diff(rootSessionId, taskId, path, signal) {
      const { worktree } = await locate(rootSessionId, taskId);
      const changes = await changesOf(worktree, signal);
      if (!changes.files.some((file) => file.path === path)) throw notFound();
      const result = await runGit(git(worktree.path, signal, maxDiffBytes), [
        'diff',
        '--no-color',
        '--no-renames',
        worktree.meta.base,
        '--',
        path,
      ]);
      if (result.exitCode !== 0)
        throw new TaskChangesError('task-changes-failed', '无法读取这个文件的改动');
      return { path, diff: result.stdout, truncated: result.truncated };
    },

    async plannedPaths(rootSessionId, taskId) {
      const { worktree } = await locate(rootSessionId, taskId);
      await changesOf(worktree);
      return (await allFiles(worktree)).map((file) => projectRelative(worktree, file.path));
    },

    async apply(rootSessionId, taskId, applyOptions = {}) {
      const { signal, capture } = applyOptions;
      const { folder, worktree } = await locate(rootSessionId, taskId);
      requireSettled(rootSessionId, taskId);
      const projectRoot = await realpath(folder.folderPath);
      return withWorkspaceMutation(projectRoot, async () => {
        const topLevel = await runGit(git(projectRoot, signal), ['rev-parse', '--show-toplevel']);
        if (
          topLevel.exitCode !== 0 ||
          (await realpath(topLevel.stdout.trim())) !== (await realpath(worktree.meta.repoRoot))
        )
          throw new TaskChangesError(
            'task-changes-failed',
            '项目文件夹所在的 Git 仓库与子任务创建时不同，无法应用',
          );
        // Lists the changes first: it also records new files in the worktree's own index.
        const summary = await changesOf(worktree, signal);
        const files = await allFiles(worktree, signal);
        const reported = {
          branch: worktree.meta.branch,
          files: summary.files,
          filesTruncated: summary.filesTruncated,
        };
        if (files.length === 0) {
          await manager.remove(folder.projectId, taskId);
          return { status: 'applied', ...reported };
        }
        const unsafe = files.find(
          (file) =>
            file.path === '.git' || file.path.startsWith('.git/') || file.path.includes('\0'),
        );
        if (unsafe !== undefined)
          throw new TaskChangesError(
            'task-changes-unsupported',
            `改动包含 Git 内部路径 ${unsafe.path}，不会应用`,
          );
        const patch = await patchOf(worktree, signal);
        if (
          /^(?:(?:new file|deleted file) mode|old mode|new mode) (?:120000|160000)$/m.test(patch) ||
          /^index [0-9a-f]+\.\.[0-9a-f]+ (?:120000|160000)$/m.test(patch)
        )
          throw new TaskChangesError(
            'task-changes-unsupported',
            '改动包含符号链接或子模块，不会应用；请手动处理',
          );
        const directory = await mkdtemp(join(tmpdir(), 'weave-apply-'));
        try {
          const patchFile = join(directory, 'changes.patch');
          await writeFile(patchFile, patch, { encoding: 'utf8', mode: 0o600 });
          const repo = git(worktree.meta.repoRoot, signal);
          const check = await runGit(repo, ['apply', '--check', '--whitespace=nowarn', patchFile]);
          if (check.exitCode !== 0) {
            const conflicts = conflictPaths(check.stderr).map((path) =>
              projectRelative(worktree, path),
            );
            throw new TaskChangesError(
              'task-changes-conflict',
              conflicts.length === 0
                ? '改动与项目里的当前内容冲突，没有写入任何文件'
                : `改动与项目里的当前内容冲突，没有写入任何文件：${conflicts.slice(0, 20).join('、')}`,
              conflicts.length === 0
                ? files.map((file) => projectRelative(worktree, file.path))
                : conflicts,
            );
          }
          const rootIdentity = await workspaceRootIdentity(projectRoot);
          const evidence = new Map<
            string,
            { snapshotId: string; previous: string | undefined; existed: boolean }
          >();
          if (capture !== undefined) {
            const intents = files.map((file) => {
              const path = projectRelative(worktree, file.path);
              const snapshotId = randomUUID();
              evidence.set(file.path, { snapshotId, previous: undefined, existed: false });
              return {
                type: 'workspace.file-write-intent' as const,
                payload: {
                  snapshotId,
                  turnId: capture.turnId,
                  toolCallId: capture.toolCallId,
                  rootIdentity,
                  path,
                },
              };
            });
            // Durable barrier: the intents must exist before anything is written.
            await capture.append(intents);
            const snapshots: NewSessionEvent[] = [];
            for (const file of files) {
              const entry = evidence.get(file.path)!;
              const target = join(projectRoot, ...projectRelative(worktree, file.path).split('/'));
              const existed = await stat(target).then(
                () => true,
                () => false,
              );
              const previous = existed ? await readCapturable(target) : '';
              entry.existed = existed;
              entry.previous = previous;
              if (previous === undefined) continue;
              snapshots.push({
                type: 'workspace.file-snapshot',
                payload: {
                  snapshotId: entry.snapshotId,
                  turnId: capture.turnId,
                  toolCallId: capture.toolCallId,
                  rootIdentity,
                  path: projectRelative(worktree, file.path),
                  existedBefore: existed,
                  previousContent: previous,
                  beforeDigest: fileContentDigest(previous),
                },
              });
            }
            if (snapshots.length > 0) await capture.append(snapshots);
          }
          const applied = await runGit(repo, ['apply', '--whitespace=nowarn', patchFile]);
          if (capture !== undefined) {
            const outcomes: NewSessionEvent[] = [];
            for (const file of files) {
              const entry = evidence.get(file.path)!;
              const path = projectRelative(worktree, file.path);
              const base = {
                snapshotId: entry.snapshotId,
                turnId: capture.turnId,
                toolCallId: capture.toolCallId,
                rootIdentity,
                path,
              };
              const target = join(projectRoot, ...path.split('/'));
              const after =
                applied.exitCode === 0 && file.status !== 'D'
                  ? await readCapturable(target)
                  : undefined;
              if (after !== undefined && entry.previous !== undefined)
                outcomes.push({
                  type: 'workspace.file-write',
                  payload: {
                    ...base,
                    status: 'succeeded',
                    captureStatus: 'captured',
                    afterContent: after,
                    afterDigest: fileContentDigest(after),
                    fileIdentity: await workspaceFileIdentity(target),
                  },
                });
              else
                outcomes.push({
                  type: 'workspace.file-write',
                  payload: {
                    ...base,
                    status: 'failed',
                    captureStatus: 'unavailable',
                    reason:
                      applied.exitCode !== 0
                        ? 'write-failed'
                        : file.status === 'D'
                          ? 'apply-deleted-file'
                          : 'apply-uncapturable-file',
                  },
                });
            }
            await capture.append(outcomes);
          }
          if (applied.exitCode !== 0)
            throw new TaskChangesError(
              'task-changes-failed',
              `应用补丁失败：${applied.stderr.trim().slice(0, 300)}`,
            );
          await manager.remove(folder.projectId, taskId);
          return { status: 'applied', ...reported };
        } catch (error) {
          if (error instanceof GitOperationError)
            throw new TaskChangesError('task-changes-failed', error.message, [], { cause: error });
          throw error;
        } finally {
          await rm(directory, { recursive: true, force: true });
        }
      });
    },

    async discard(rootSessionId, taskId) {
      const { folder } = await locate(rootSessionId, taskId);
      requireSettled(rootSessionId, taskId);
      await manager.remove(folder.projectId, taskId);
    },
  };
}
