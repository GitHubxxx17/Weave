import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRuntime } from '@weave/runtime';
import { createInMemorySessionEventStore } from '@weave/session';
import { createInMemoryProjectStore } from '@weave/workspace';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { createSessionService } from '../src/session-service.js';
import { createTaskChangesService } from '../src/task-changes.js';
import { createTaskWorktreeManager } from '../src/task-worktrees.js';

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

const loopbackHost = '127.0.0.1:4317';
const json = { Host: loopbackHost, 'Content-Type': 'application/json' };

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

async function setup(options: { remote?: string | undefined; settled?: boolean } = {}) {
  const root = await mkdtemp(join(process.env.KIROCREW_SCRATCH ?? tmpdir(), 'weave-changes-api-'));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const repo = join(root, 'repo');
  await mkdir(repo);
  git(repo, 'init', '-q', '-b', 'main');
  await writeFile(join(repo, 'a.txt'), 'one\ntwo\nthree\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'init');
  const runtime = createRuntime();
  await runtime.start();
  cleanup.push(() => runtime.stop());
  const projectStore = createInMemoryProjectStore();
  const sessionStore = createInMemorySessionEventStore();
  cleanup.push(
    () => projectStore.close(),
    () => sessionStore.close(),
  );
  const project = await projectStore.createProject({
    name: 'Test',
    folderName: 'test',
    folderPath: repo,
  });
  const sessionService = createSessionService({ projectStore, sessionStore });
  const session = await sessionService.create(project.id);
  const manager = createTaskWorktreeManager({ directory: join(root, 'data', 'worktrees') });
  const settled = new Map<string, boolean>();
  const taskChangesService = createTaskChangesService({
    manager,
    projectStore,
    taskSettled: (_root, taskId) => settled.get(taskId),
  });
  const remote = 'remote' in options ? options.remote : '127.0.0.1';
  const app = createApp(runtime, {
    projectStore,
    sessionService,
    taskChangesService,
    taskChangesRemoteAddress: () => remote,
  });
  const taskId = randomUUID();
  const worktree = await manager.create({
    projectId: project.id,
    rootSessionId: session.id,
    taskId,
    projectRoot: repo,
  });
  settled.set(taskId, options.settled ?? true);
  await writeFile(join(worktree.workspaceRoot, 'a.txt'), 'one\nTWO\nthree\n');
  await writeFile(join(worktree.workspaceRoot, 'b.txt'), 'brand new\n');
  const url = (suffix: string, sessionId = session.id, id = taskId) =>
    `/sessions/${sessionId}/tasks/${id}/${suffix}`;
  return { app, repo, taskId, worktree, session, url, sessionService, project };
}

type Setup = Awaited<ReturnType<typeof setup>>;

function post(
  f: Setup,
  suffix: string,
  body: unknown = {},
  headers: Record<string, string> = json,
) {
  return f.app.request(f.url(suffix), { method: 'POST', headers, body: JSON.stringify(body) });
}

describe('task changes routes', { timeout: 60_000 }, () => {
  it('lists the changes and returns the diff of one file', async () => {
    const f = await setup();
    const list = await f.app.request(f.url('changes'), { headers: { Host: loopbackHost } });
    expect(list.status).toBe(200);
    const body = (await list.json()) as { files: { path: string; status: string }[] };
    expect(body).toMatchObject({ branch: f.worktree.meta.branch, projectId: f.project.id });
    expect(body.files.sort((a, b) => a.path.localeCompare(b.path))).toEqual([
      { path: 'a.txt', status: 'modified' },
      { path: 'b.txt', status: 'added' },
    ]);
    const diff = await f.app.request(f.url('changes?path=a.txt'), {
      headers: { Host: loopbackHost },
    });
    expect(diff.status).toBe(200);
    expect(await diff.json()).toMatchObject({
      path: 'a.txt',
      diff: expect.stringContaining('+TWO'),
    });
    const unknown = await f.app.request(f.url('changes?path=missing.txt'), {
      headers: { Host: loopbackHost },
    });
    expect(unknown.status).toBe(404);
    const extra = await f.app.request(f.url('changes?other=1'), {
      headers: { Host: loopbackHost },
    });
    expect(extra.status).toBe(400);
  });

  it('applies the changes to the Project folder and removes the worktree', async () => {
    const f = await setup();
    const response = await post(f, 'apply');
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      status: 'applied',
      branch: f.worktree.meta.branch,
    });
    expect(await readFile(join(f.repo, 'a.txt'), 'utf8')).toBe('one\nTWO\nthree\n');
    expect(await readFile(join(f.repo, 'b.txt'), 'utf8')).toBe('brand new\n');
    expect(await exists(f.worktree.path)).toBe(false);
    const again = await f.app.request(f.url('changes'), { headers: { Host: loopbackHost } });
    expect(again.status).toBe(404);
  });

  it('answers a conflict with the file list and writes nothing', async () => {
    const f = await setup();
    await writeFile(join(f.repo, 'a.txt'), 'one\nMINE\nthree\n');
    const response = await post(f, 'apply');
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      error: { code: 'task-changes-conflict', conflicts: ['a.txt'] },
    });
    expect(await readFile(join(f.repo, 'a.txt'), 'utf8')).toBe('one\nMINE\nthree\n');
    expect(await exists(join(f.repo, 'b.txt'))).toBe(false);
    expect(await exists(f.worktree.path)).toBe(true);
  });

  it('discards the worktree without touching the Project folder', async () => {
    const f = await setup();
    const response = await post(f, 'discard');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'discarded', taskId: f.taskId });
    expect(await exists(f.worktree.path)).toBe(false);
    expect(await readFile(join(f.repo, 'a.txt'), 'utf8')).toBe('one\ntwo\nthree\n');
  });

  it('refuses to apply or discard a task that has not finished', async () => {
    const f = await setup({ settled: false });
    for (const suffix of ['apply', 'discard']) {
      const response = await post(f, suffix);
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ error: { code: 'task-changes-not-settled' } });
    }
    expect(await exists(f.worktree.path)).toBe(true);
  });

  it('does not expose another Session or an unknown task', async () => {
    const f = await setup();
    const other = await f.sessionService.create(f.project.id);
    for (const [sessionId, taskId] of [
      [other.id, f.taskId],
      [f.session.id, randomUUID()],
      ['not-a-session', f.taskId],
    ] as const) {
      const response = await f.app.request(f.url('changes', sessionId, taskId), {
        headers: { Host: loopbackHost },
      });
      expect(response.status).toBe(404);
      const write = await f.app.request(f.url('apply', sessionId, taskId), {
        method: 'POST',
        headers: json,
        body: '{}',
      });
      expect(write.status).toBe(404);
    }
    expect(await exists(join(f.repo, 'b.txt'))).toBe(false);
  });

  it('rejects bodies with fields', async () => {
    const f = await setup();
    expect((await post(f, 'apply', { force: true })).status).toBe(400);
    expect(await exists(join(f.repo, 'b.txt'))).toBe(false);
  });

  it('refuses writes from a non-loopback peer but still serves reads', async () => {
    for (const remote of ['192.168.1.20', undefined]) {
      const f = await setup({ remote });
      for (const suffix of ['apply', 'discard']) {
        const response = await post(f, suffix);
        expect(response.status).toBe(403);
        expect(await response.json()).toMatchObject({ error: { code: 'task-changes-local-only' } });
      }
      expect(await exists(f.worktree.path)).toBe(true);
      expect(await exists(join(f.repo, 'b.txt'))).toBe(false);
      const list = await f.app.request(f.url('changes'), { headers: { Host: loopbackHost } });
      expect(list.status).toBe(200);
    }
  });

  it('rejects forged Host or Origin and text/plain bodies before the handler runs', async () => {
    const f = await setup();
    for (const headers of [
      { Host: 'evil.example:4317', 'Content-Type': 'application/json' },
      { Host: loopbackHost, Origin: 'http://evil.example', 'Content-Type': 'application/json' },
      { Host: loopbackHost, 'Sec-Fetch-Site': 'cross-site', 'Content-Type': 'application/json' },
    ]) {
      for (const suffix of ['apply', 'discard']) {
        const response = await post(f, suffix, {}, headers);
        expect(response.status).toBe(403);
      }
    }
    for (const suffix of ['apply', 'discard']) {
      const response = await post(
        f,
        suffix,
        {},
        { Host: loopbackHost, 'Content-Type': 'text/plain' },
      );
      expect(response.status).toBe(415);
    }
    const read = await f.app.request(f.url('changes'), { headers: { Host: 'evil.example:4317' } });
    expect(read.status).toBe(403);
    expect(await exists(f.worktree.path)).toBe(true);
    expect(await exists(join(f.repo, 'b.txt'))).toBe(false);
    expect(await readFile(join(f.repo, 'a.txt'), 'utf8')).toBe('one\ntwo\nthree\n');
  });
});
