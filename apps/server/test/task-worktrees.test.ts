import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInMemorySessionEventStore } from '@weave/session';
import { afterEach, describe, expect, it } from 'vitest';
import {
  cleanTaskWorktrees,
  createTaskWorktreeManager,
  maxTaskWorktreesPerProject,
  TaskWorktreeError,
} from '../src/task-worktrees.js';

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync(
    'git',
    ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args],
    { cwd, encoding: 'utf8' },
  );
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

async function fixture(options: { commit?: boolean; subdirectory?: boolean } = {}) {
  const root = await mkdtemp(join(process.env.KIROCREW_SCRATCH ?? tmpdir(), 'weave-worktrees-'));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const repo = join(root, 'repo');
  await mkdir(repo);
  git(repo, 'init', '-q', '-b', 'main');
  await mkdir(join(repo, 'src'));
  await writeFile(join(repo, 'src', 'a.txt'), 'one\n');
  await writeFile(join(repo, 'keep.txt'), 'keep\n');
  if (options.commit !== false) {
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'init');
  }
  const manager = createTaskWorktreeManager({ directory: join(root, 'data', 'worktrees') });
  const projectRoot = options.subdirectory === true ? join(repo, 'src') : repo;
  return { root, repo, manager, projectRoot, projectId: randomUUID() };
}

describe('task worktrees', { timeout: 60_000 }, () => {
  it('creates a worktree on a new branch from HEAD without uncommitted changes', async () => {
    const f = await fixture();
    await writeFile(join(f.repo, 'keep.txt'), 'dirty\n');
    await writeFile(join(f.repo, 'untracked.txt'), 'new\n');
    const taskId = randomUUID();
    const worktree = await f.manager.create({
      projectId: f.projectId,
      rootSessionId: 'root',
      taskId,
      projectRoot: f.repo,
    });
    expect(worktree.path).toBe(join(f.manager.directory, f.projectId, taskId));
    expect(worktree.meta.branch).toBe(`weave/task-${taskId.slice(0, 8)}`);
    expect(worktree.meta.base).toBe(git(f.repo, 'rev-parse', 'HEAD').trim());
    expect(await readFile(join(worktree.workspaceRoot, 'keep.txt'), 'utf8')).toBe('keep\n');
    expect(await exists(join(worktree.workspaceRoot, 'untracked.txt'))).toBe(false);
    expect(git(worktree.path, 'branch', '--show-current').trim()).toBe(worktree.meta.branch);
    expect(await readFile(join(f.repo, 'keep.txt'), 'utf8')).toBe('dirty\n');
    expect((await f.manager.get(f.projectId, taskId))?.meta.base).toBe(worktree.meta.base);
  });

  it('keeps the Project folder subdirectory as the workspace root', async () => {
    const f = await fixture({ subdirectory: true });
    const worktree = await f.manager.create({
      projectId: f.projectId,
      rootSessionId: 'root',
      taskId: randomUUID(),
      projectRoot: f.projectRoot,
    });
    expect(worktree.meta.subdirectory).toBe('src');
    expect(await readFile(join(worktree.workspaceRoot, 'a.txt'), 'utf8')).toBe('one\n');
  });

  it('does not run Git hooks while creating', async () => {
    const f = await fixture();
    const marker = join(f.root, 'hook-ran');
    await writeFile(
      join(f.repo, '.git', 'hooks', 'post-checkout'),
      `#!/bin/sh\ntouch "${marker}"\n`,
      { mode: 0o755 },
    );
    await f.manager.create({
      projectId: f.projectId,
      rootSessionId: 'root',
      taskId: randomUUID(),
      projectRoot: f.repo,
    });
    expect(await exists(marker)).toBe(false);
  });

  it('refuses a folder that is not a Git repository', async () => {
    const f = await fixture();
    const plain = join(f.root, 'plain');
    await mkdir(plain);
    await expect(
      f.manager.create({
        projectId: f.projectId,
        rootSessionId: 'root',
        taskId: randomUUID(),
        projectRoot: plain,
      }),
    ).rejects.toMatchObject({ code: 'worktree-not-git' });
    expect(await exists(join(f.manager.directory, f.projectId))).toBe(false);
  });

  it('refuses a repository without commits', async () => {
    const f = await fixture({ commit: false });
    await expect(
      f.manager.create({
        projectId: f.projectId,
        rootSessionId: 'root',
        taskId: randomUUID(),
        projectRoot: f.repo,
      }),
    ).rejects.toMatchObject({ code: 'worktree-no-commits' });
  });

  it('enforces the per-Project limit and frees a slot on remove', async () => {
    const f = await fixture();
    const ids: string[] = [];
    for (let index = 0; index < maxTaskWorktreesPerProject; index++) {
      const taskId = randomUUID();
      ids.push(taskId);
      await f.manager.create({
        projectId: f.projectId,
        rootSessionId: 'root',
        taskId,
        projectRoot: f.repo,
      });
    }
    const extra = {
      projectId: f.projectId,
      rootSessionId: 'root',
      taskId: randomUUID(),
      projectRoot: f.repo,
    };
    await expect(f.manager.create(extra)).rejects.toBeInstanceOf(TaskWorktreeError);
    await expect(f.manager.create(extra)).rejects.toMatchObject({ code: 'worktree-limit' });
    // Another Project has its own budget.
    await f.manager.create({ ...extra, projectId: randomUUID(), taskId: randomUUID() });
    await f.manager.remove(f.projectId, ids[0]!);
    await f.manager.create(extra);
  }, 30_000);

  it('lists changed, added and deleted files with a diff stat', async () => {
    const f = await fixture();
    const worktree = await f.manager.create({
      projectId: f.projectId,
      rootSessionId: 'root',
      taskId: randomUUID(),
      projectRoot: f.repo,
    });
    expect((await f.manager.changes(worktree)).files).toEqual([]);
    await writeFile(join(worktree.path, 'src', 'a.txt'), 'two\n');
    await writeFile(join(worktree.path, 'added.txt'), 'added\n');
    await rm(join(worktree.path, 'keep.txt'));
    const changes = await f.manager.changes(worktree);
    expect(changes.branch).toBe(worktree.meta.branch);
    expect([...changes.files].sort((a, b) => a.path.localeCompare(b.path))).toEqual([
      { path: 'added.txt', status: 'added' },
      { path: 'keep.txt', status: 'deleted' },
      { path: 'src/a.txt', status: 'modified' },
    ]);
    expect(changes.filesTruncated).toBe(false);
    expect(changes.diffStat).toContain('3 files changed');
  });

  it('reports committed changes relative to the starting commit', async () => {
    const f = await fixture();
    const worktree = await f.manager.create({
      projectId: f.projectId,
      rootSessionId: 'root',
      taskId: randomUUID(),
      projectRoot: f.repo,
    });
    await writeFile(join(worktree.path, 'later.txt'), 'x\n');
    git(worktree.path, 'add', '.');
    git(worktree.path, 'commit', '-q', '-m', 'child commit');
    expect((await f.manager.changes(worktree)).files).toEqual([
      { path: 'later.txt', status: 'added' },
    ]);
  });

  it('removes the directory, record, branch and registration', async () => {
    const f = await fixture();
    const taskId = randomUUID();
    const worktree = await f.manager.create({
      projectId: f.projectId,
      rootSessionId: 'root',
      taskId,
      projectRoot: f.repo,
    });
    await writeFile(join(worktree.path, 'dirty.txt'), 'x\n');
    await f.manager.remove(f.projectId, taskId);
    expect(await exists(worktree.path)).toBe(false);
    expect(await f.manager.get(f.projectId, taskId)).toBeUndefined();
    expect(git(f.repo, 'branch', '--list', worktree.meta.branch).trim()).toBe('');
    expect(git(f.repo, 'worktree', 'list', '--porcelain')).not.toContain(taskId);
    await f.manager.remove(f.projectId, taskId);
  });

  it('removes every worktree of a deleted root Session only', async () => {
    const f = await fixture();
    const make = (rootSessionId: string) =>
      f.manager.create({
        projectId: f.projectId,
        rootSessionId,
        taskId: randomUUID(),
        projectRoot: f.repo,
      });
    const [a1, a2, b1] = [await make('a'), await make('a'), await make('b')];
    await f.manager.removeForRootSession('a');
    expect(await exists(a1.path)).toBe(false);
    expect(await exists(a2.path)).toBe(false);
    expect(await exists(b1.path)).toBe(true);
  });

  it('reconciles on startup: drops dead tasks and unrecorded directories, keeps live ones', async () => {
    const f = await fixture();
    const make = () =>
      f.manager.create({
        projectId: f.projectId,
        rootSessionId: 'root',
        taskId: randomUUID(),
        projectRoot: f.repo,
      });
    const live = await make();
    const dead = await make();
    const orphan = join(f.manager.directory, f.projectId, randomUUID());
    await mkdir(orphan, { recursive: true });
    const removed = await f.manager.reconcile(async (meta) => meta.taskId === live.meta.taskId);
    expect(removed).toContain(dead.meta.taskId);
    expect(await exists(live.path)).toBe(true);
    expect(await exists(dead.path)).toBe(false);
    expect(await exists(orphan)).toBe(false);
    expect(git(f.repo, 'branch', '--list', dead.meta.branch).trim()).toBe('');
  });

  it('keeps worktrees whose liveness cannot be checked', async () => {
    const f = await fixture();
    const worktree = await f.manager.create({
      projectId: f.projectId,
      rootSessionId: 'root',
      taskId: randomUUID(),
      projectRoot: f.repo,
    });
    await f.manager.reconcile(async () => {
      throw new Error('store unavailable');
    });
    expect(await exists(worktree.path)).toBe(true);
  });

  it('reports the size of each worktree', async () => {
    const f = await fixture();
    const worktree = await f.manager.create({
      projectId: f.projectId,
      rootSessionId: 'root',
      taskId: randomUUID(),
      projectRoot: f.repo,
    });
    const usage = await f.manager.usage();
    expect(usage).toHaveLength(1);
    expect(usage[0]).toMatchObject({ taskId: worktree.meta.taskId, path: worktree.path });
    expect(usage[0]!.sizeBytes).toBeGreaterThan(0);
  });

  it('rejects ids that could leave the worktree directory', async () => {
    const f = await fixture();
    await expect(f.manager.get('../escape', randomUUID())).rejects.toBeInstanceOf(
      TaskWorktreeError,
    );
    await expect(f.manager.remove(f.projectId, '../../x')).rejects.toBeInstanceOf(
      TaskWorktreeError,
    );
  });
});

// Creates several real `git worktree`s per test, up to 3 s when idle.
describe('cleanTaskWorktrees', { timeout: 60_000 }, () => {
  it('keeps worktrees of known tasks and drops the rest', async () => {
    const f = await fixture();
    const make = (rootSessionId: string, taskId: string) =>
      f.manager.create({
        projectId: f.projectId,
        rootSessionId,
        taskId,
        projectRoot: f.repo,
      });
    const store = createInMemorySessionEventStore();
    const known = randomUUID();
    const unknown = randomUUID();
    const orphanRoot = randomUUID();
    const deletedRoot = randomUUID();
    const deletedTask = randomUUID();
    await store.append('root', [{ type: 'session.created', payload: {} }]);
    await store.append(deletedRoot, [
      { type: 'session.created', payload: {} },
      { type: 'session.deleted', payload: {} },
    ]);
    const accepted = (taskId: string) => ({
      version: 1 as const,
      taskId,
      rootSessionId: 'root',
      parentSessionId: 'root',
      parentExecutionId: 'e',
      parentTurnId: 't',
      parentToolCallId: 'c',
      childSessionId: randomUUID(),
      childExecutionId: randomUUID(),
      childTurnId: randomUUID(),
      childUserMessageId: randomUUID(),
      requestId: `agent-task:${taskId}`,
      requestDigest: 'a'.repeat(64),
      depth: 1 as const,
      title: 'T',
      prompt: 'P',
      access: 'workspace' as const,
      isolation: 'worktree' as const,
      settings: {
        provider: 'p',
        model: 'm',
        permissionMode: 'ask' as const,
        useProviderDefaults: false as const,
      },
      tools: [],
      project: { projectId: f.projectId, folderRevision: 0 },
    });
    await store.append('root', [{ type: 'agent.task.accepted', payload: accepted(known) }]);
    await make('root', known);
    await make('root', unknown);
    await make(orphanRoot, randomUUID());
    await make(deletedRoot, deletedTask);
    const removed = await cleanTaskWorktrees(f.manager, store);
    expect(removed).toHaveLength(3);
    const left = await f.manager.list();
    expect(left.map(({ meta }) => meta.taskId)).toEqual([known]);
  }, 30_000);
});
