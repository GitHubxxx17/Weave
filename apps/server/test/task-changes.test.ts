import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collectSafeFileUndo, type NewSessionEvent, type SessionEvent } from '@weave/session';
import { createInMemoryProjectStore } from '@weave/workspace';
import { afterEach, describe, expect, it } from 'vitest';
import { createTaskChangesService, TaskChangesError } from '../src/task-changes.js';
import { createTaskWorktreeManager } from '../src/task-worktrees.js';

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

const lines = (...values: string[]) => `${values.join('\n')}\n`;

async function fixture(options: { subdirectory?: boolean; settled?: boolean } = {}) {
  const root = await mkdtemp(join(process.env.KIROCREW_SCRATCH ?? tmpdir(), 'weave-changes-'));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const repo = join(root, 'repo');
  await mkdir(join(repo, 'pkg'), { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  await writeFile(join(repo, 'pkg', 'a.txt'), lines('1', '2', '3', '4', '5', '6', '7', '8'));
  await writeFile(join(repo, 'pkg', 'gone.txt'), 'gone\n');
  await writeFile(join(repo, 'pkg', 'image.bin'), Buffer.from([0, 1, 2, 3, 0, 255]));
  await writeFile(join(repo, 'outside.txt'), 'outside\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'init');
  const folder = options.subdirectory === true ? join(repo, 'pkg') : repo;
  const projects = createInMemoryProjectStore();
  cleanup.push(() => projects.close());
  const project = await projects.createProject({
    name: 'Test',
    folderName: 'test',
    folderPath: folder,
  });
  const rootSessionId = randomUUID();
  await projects.attachSession(project.id, rootSessionId);
  const manager = createTaskWorktreeManager({ directory: join(root, 'data', 'worktrees') });
  const settled = new Map<string, boolean>();
  const service = createTaskChangesService({
    manager,
    projectStore: projects,
    taskSettled: (_root, taskId) => settled.get(taskId),
  });
  async function spawn() {
    const taskId = randomUUID();
    const worktree = await manager.create({
      projectId: project.id,
      rootSessionId,
      taskId,
      projectRoot: folder,
    });
    settled.set(taskId, options.settled ?? true);
    return { taskId, worktree, dir: worktree.workspaceRoot };
  }
  const prefix = options.subdirectory === true ? '' : 'pkg/';
  return { root, repo, folder, service, manager, rootSessionId, spawn, settled, prefix, project };
}

describe('task changes', { timeout: 60_000 }, () => {
  it('applies added, modified, deleted and binary files and removes the worktree', async () => {
    const f = await fixture();
    const task = await f.spawn();
    await writeFile(
      join(task.dir, 'pkg', 'a.txt'),
      lines('1', '2', 'changed', '4', '5', '6', '7', '8'),
    );
    await writeFile(join(task.dir, 'pkg', 'new.txt'), 'new file\n');
    await rm(join(task.dir, 'pkg', 'gone.txt'));
    await writeFile(join(task.dir, 'pkg', 'image.bin'), Buffer.from([9, 8, 7, 0, 0, 1]));
    await writeFile(join(task.dir, 'pkg', 'fresh.bin'), Buffer.from([0, 0, 0, 1]));
    const listed = await f.service.list(f.rootSessionId, task.taskId);
    expect(listed.files.map(({ path }) => path).sort()).toEqual([
      'pkg/a.txt',
      'pkg/fresh.bin',
      'pkg/gone.txt',
      'pkg/image.bin',
      'pkg/new.txt',
    ]);
    const result = await f.service.apply(f.rootSessionId, task.taskId);
    expect(result.status).toBe('applied');
    expect(await readFile(join(f.repo, 'pkg', 'a.txt'), 'utf8')).toBe(
      lines('1', '2', 'changed', '4', '5', '6', '7', '8'),
    );
    expect(await readFile(join(f.repo, 'pkg', 'new.txt'), 'utf8')).toBe('new file\n');
    expect(await exists(join(f.repo, 'pkg', 'gone.txt'))).toBe(false);
    expect([...(await readFile(join(f.repo, 'pkg', 'image.bin')))]).toEqual([9, 8, 7, 0, 0, 1]);
    expect([...(await readFile(join(f.repo, 'pkg', 'fresh.bin')))]).toEqual([0, 0, 0, 1]);
    // Applying never commits or stages.
    expect(git(f.repo, 'rev-list', '--count', 'HEAD').trim()).toBe('1');
    expect(git(f.repo, 'diff', '--cached', '--name-only').trim()).toBe('');
    expect(await exists(task.worktree.path)).toBe(false);
    expect(git(f.repo, 'branch', '--list', task.worktree.meta.branch).trim()).toBe('');
    await expect(f.service.apply(f.rootSessionId, task.taskId)).rejects.toMatchObject({
      code: 'task-changes-not-found',
    });
  });

  it('applies only the Project folder part when the folder is a repository subdirectory', async () => {
    const f = await fixture({ subdirectory: true });
    const task = await f.spawn();
    await writeFile(join(task.dir, 'a.txt'), lines('top', '2', '3', '4', '5', '6', '7', '8'));
    await writeFile(join(task.worktree.path, 'outside.txt'), 'edited outside the folder\n');
    expect((await f.service.plannedPaths(f.rootSessionId, task.taskId)).sort()).toEqual(['a.txt']);
    await f.service.apply(f.rootSessionId, task.taskId);
    expect((await readFile(join(f.repo, 'pkg', 'a.txt'), 'utf8')).startsWith('top\n')).toBe(true);
    expect(await readFile(join(f.repo, 'outside.txt'), 'utf8')).toBe('outside\n');
  });

  it('keeps changes already made in the Project folder and applies the rest', async () => {
    const f = await fixture();
    const task = await f.spawn();
    await writeFile(
      join(task.dir, 'pkg', 'a.txt'),
      lines('1', 'child', '3', '4', '5', '6', '7', '8'),
    );
    await writeFile(join(f.repo, 'pkg', 'a.txt'), lines('1', '2', '3', '4', '5', '6', '7', 'mine'));
    await f.service.apply(f.rootSessionId, task.taskId);
    expect(await readFile(join(f.repo, 'pkg', 'a.txt'), 'utf8')).toBe(
      lines('1', 'child', '3', '4', '5', '6', '7', 'mine'),
    );
  });

  it('writes nothing and lists the conflicting files when a change does not fit', async () => {
    const f = await fixture();
    const task = await f.spawn();
    await writeFile(
      join(task.dir, 'pkg', 'a.txt'),
      lines('1', '2', 'child', '4', '5', '6', '7', '8'),
    );
    await writeFile(join(task.dir, 'pkg', 'other.txt'), 'other\n');
    await writeFile(join(f.repo, 'pkg', 'a.txt'), lines('1', '2', 'mine', '4', '5', '6', '7', '8'));
    await expect(f.service.apply(f.rootSessionId, task.taskId)).rejects.toMatchObject({
      code: 'task-changes-conflict',
      conflicts: ['pkg/a.txt'],
    });
    expect(await readFile(join(f.repo, 'pkg', 'a.txt'), 'utf8')).toBe(
      lines('1', '2', 'mine', '4', '5', '6', '7', '8'),
    );
    expect(await exists(join(f.repo, 'pkg', 'other.txt'))).toBe(false);
    // The worktree stays so the changes are not lost.
    expect(await exists(task.worktree.path)).toBe(true);
    expect((await f.service.list(f.rootSessionId, task.taskId)).files).toHaveLength(2);
  });

  it('reports a new file that already exists in the Project folder as a conflict', async () => {
    const f = await fixture();
    const task = await f.spawn();
    await writeFile(join(task.dir, 'pkg', 'new.txt'), 'child\n');
    await writeFile(join(f.repo, 'pkg', 'new.txt'), 'mine\n');
    await expect(f.service.apply(f.rootSessionId, task.taskId)).rejects.toMatchObject({
      code: 'task-changes-conflict',
      conflicts: ['pkg/new.txt'],
    });
    expect(await readFile(join(f.repo, 'pkg', 'new.txt'), 'utf8')).toBe('mine\n');
  });

  it('refuses symbolic links and keeps the Project folder untouched', async () => {
    const f = await fixture();
    const task = await f.spawn();
    await writeFile(join(task.dir, 'pkg', 'a.txt'), lines('x', '2', '3', '4', '5', '6', '7', '8'));
    await symlink('/etc/hosts', join(task.dir, 'pkg', 'link'));
    await expect(f.service.apply(f.rootSessionId, task.taskId)).rejects.toMatchObject({
      code: 'task-changes-unsupported',
    });
    expect((await readFile(join(f.repo, 'pkg', 'a.txt'), 'utf8')).startsWith('1\n')).toBe(true);
    expect(await exists(join(f.repo, 'pkg', 'link'))).toBe(false);
  });

  it('applies and discards only after the task has finished', async () => {
    const f = await fixture({ settled: false });
    const task = await f.spawn();
    await writeFile(join(task.dir, 'pkg', 'new.txt'), 'x\n');
    for (const operation of [
      () => f.service.apply(f.rootSessionId, task.taskId),
      () => f.service.discard(f.rootSessionId, task.taskId),
    ])
      await expect(operation()).rejects.toMatchObject({ code: 'task-changes-not-settled' });
    expect(await exists(task.worktree.path)).toBe(true);
    f.settled.set(task.taskId, true);
    await f.service.discard(f.rootSessionId, task.taskId);
    expect(await exists(task.worktree.path)).toBe(false);
    expect(await exists(join(f.repo, 'pkg', 'new.txt'))).toBe(false);
  });

  it('does not reach a worktree through another Session or an unknown task', async () => {
    const f = await fixture();
    const task = await f.spawn();
    const other = randomUUID();
    await f.service.list(f.rootSessionId, task.taskId);
    await expect(f.service.list(other, task.taskId)).rejects.toBeInstanceOf(TaskChangesError);
    await expect(f.service.list(f.rootSessionId, randomUUID())).rejects.toMatchObject({
      code: 'task-changes-not-found',
    });
  });

  it('returns the diff of one changed file and rejects other paths', async () => {
    const f = await fixture();
    const task = await f.spawn();
    await writeFile(
      join(task.dir, 'pkg', 'a.txt'),
      lines('1', '2', 'diffed', '4', '5', '6', '7', '8'),
    );
    const diff = await f.service.diff(f.rootSessionId, task.taskId, 'pkg/a.txt');
    expect(diff.diff).toContain('+diffed');
    expect(diff.truncated).toBe(false);
    await expect(
      f.service.diff(f.rootSessionId, task.taskId, 'pkg/gone.txt'),
    ).rejects.toMatchObject({ code: 'task-changes-not-found' });
    await expect(
      f.service.diff(f.rootSessionId, task.taskId, '../outside.txt'),
    ).rejects.toMatchObject({ code: 'task-changes-not-found' });
  });

  it('removes the worktree when nothing changed', async () => {
    const f = await fixture();
    const task = await f.spawn();
    const result = await f.service.apply(f.rootSessionId, task.taskId);
    expect(result.files).toEqual([]);
    expect(await exists(task.worktree.path)).toBe(false);
  });

  describe('safe undo evidence', () => {
    async function applyWithCapture(f: Awaited<ReturnType<typeof fixture>>, taskId: string) {
      const events: NewSessionEvent[] = [];
      await f.service.apply(f.rootSessionId, taskId, {
        capture: {
          turnId: 'turn',
          toolCallId: 'call',
          append: async (batch) => {
            events.push(...batch);
          },
        },
      });
      return events;
    }

    function asStored(events: readonly NewSessionEvent[]): SessionEvent[] {
      return [
        { type: 'turn.started', payload: { turnId: 'turn' } } as NewSessionEvent,
        ...events,
      ].map(
        (event, index) =>
          ({
            ...event,
            eventId: `e${index}`,
            sessionId: 's',
            sequence: index + 1,
            occurredAt: '2026-11-30T00:00:00.000Z',
          }) as SessionEvent,
      );
    }

    it('records intent, snapshot and outcome so modified and new text files can be undone', async () => {
      const f = await fixture();
      const task = await f.spawn();
      await writeFile(
        join(task.dir, 'pkg', 'a.txt'),
        lines('1', '2', 'u', '4', '5', '6', '7', '8'),
      );
      await writeFile(join(task.dir, 'pkg', 'new.txt'), 'new\n');
      await rm(join(task.dir, 'pkg', 'gone.txt'));
      await writeFile(join(task.dir, 'pkg', 'fresh.bin'), Buffer.from([0xff, 0xfe, 0x00]));
      const events = await applyWithCapture(f, task.taskId);
      const order = events.map((event) => event.type);
      expect(order.slice(0, 4).every((type) => type === 'workspace.file-write-intent')).toBe(true);
      expect(order.at(-1)).toBe('workspace.file-write');
      const snapshots = collectSafeFileUndo(asStored(events), 'turn');
      const byPath = new Map(snapshots.map((snapshot) => [snapshot.path, snapshot]));
      expect(byPath.get('pkg/a.txt')).toMatchObject({
        existedBefore: true,
        previousContent: lines('1', '2', '3', '4', '5', '6', '7', '8'),
        unavailableReason: undefined,
      });
      expect(byPath.get('pkg/a.txt')?.afterContent).toBe(
        lines('1', '2', 'u', '4', '5', '6', '7', '8'),
      );
      expect(byPath.get('pkg/new.txt')).toMatchObject({
        existedBefore: false,
        unavailableReason: undefined,
      });
      expect(byPath.get('pkg/gone.txt')?.unavailableReason).toBe('apply-deleted-file');
      expect(byPath.get('pkg/fresh.bin')?.unavailableReason).toBe('apply-uncapturable-file');
    });

    it('records nothing when the apply is refused for a conflict', async () => {
      const f = await fixture();
      const task = await f.spawn();
      await writeFile(
        join(task.dir, 'pkg', 'a.txt'),
        lines('1', '2', 'c', '4', '5', '6', '7', '8'),
      );
      await writeFile(join(f.repo, 'pkg', 'a.txt'), lines('1', '2', 'm', '4', '5', '6', '7', '8'));
      const events: NewSessionEvent[] = [];
      await expect(
        f.service.apply(f.rootSessionId, task.taskId, {
          capture: {
            turnId: 'turn',
            toolCallId: 'call',
            append: async (batch) => {
              events.push(...batch);
            },
          },
        }),
      ).rejects.toMatchObject({ code: 'task-changes-conflict' });
      expect(events).toEqual([]);
    });
  });
});
