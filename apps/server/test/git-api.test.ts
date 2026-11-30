import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRuntime } from '@weave/runtime';
import { createInMemoryProjectStore } from '@weave/workspace';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';

const scratchRoot = process.env.KIROCREW_SCRATCH ?? tmpdir();
const resources: Array<{ close: () => Promise<void> }> = [];

afterEach(async () => {
  await Promise.all(resources.splice(0).map((resource) => resource.close()));
});

const loopbackHost = '127.0.0.1:4317';
const jsonHeaders = { Host: loopbackHost, 'Content-Type': 'application/json' };

function git(cwd: string, home: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '', HOME: home, GIT_CONFIG_NOSYSTEM: '1' },
  });
}

async function setup(
  options: {
    readonly repository?: boolean;
    readonly withFolder?: boolean;
    readonly remote?: string | undefined;
  } = {},
) {
  const { repository = true, withFolder = true } = options;
  const runtime = createRuntime();
  await runtime.start();
  const projectStore = createInMemoryProjectStore();
  const base = await mkdtemp(join(scratchRoot, 'weave-git-api-'));
  const home = join(base, 'home');
  const folder = join(base, 'repo');
  await mkdir(home);
  await mkdir(folder);
  await writeFile(
    join(home, '.gitconfig'),
    '[user]\n\tname = Tester\n\temail = tester@example.com\n[init]\n\tdefaultBranch = main\n',
  );
  if (repository) {
    git(folder, home, 'init', '-q');
    await writeFile(join(folder, 'a.txt'), 'one\n');
    await writeFile(join(folder, 'b.txt'), 'two\n');
    git(folder, home, 'add', '.');
    git(folder, home, 'commit', '-q', '-m', 'first');
  }
  resources.push({ close: () => runtime.stop() }, projectStore, {
    close: () => rm(base, { recursive: true, force: true }),
  });
  const project = await projectStore.createProject({
    name: 'Weave',
    folderName: 'repo',
    ...(withFolder ? { folderPath: folder } : {}),
  });
  const remote = 'remote' in options ? options.remote : '127.0.0.1';
  const app = createApp(runtime, {
    projectStore,
    gitEnvironment: () => ({ PATH: process.env.PATH ?? '', HOME: home }),
    gitRemoteAddress: () => remote,
  });
  return { app, projectId: project.id, folder, home };
}

async function post(
  app: ReturnType<typeof createApp>,
  path: string,
  body: unknown,
  headers: Record<string, string> = jsonHeaders,
): Promise<Response> {
  return app.request(path, { method: 'POST', headers, body: JSON.stringify(body) });
}

// Every test creates a real repository and runs several `git` processes through the HTTP
// routes: the slowest take about 1.5 s when idle and exceeded the default 5 s on loaded CI
// runners and in parallel local runs.
describe('Git panel HTTP routes', { timeout: 30_000 }, () => {
  it('reports branch, upstream state and changed files', async () => {
    const { app, projectId, folder } = await setup();
    await writeFile(join(folder, 'a.txt'), 'changed\n');
    await writeFile(join(folder, 'new.txt'), 'x\n');

    const response = await app.request(`/projects/${projectId}/git/status`, {
      headers: { Host: loopbackHost },
    });

    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    const body = (await response.json()) as {
      isRepository: boolean;
      branch: string;
      upstream: string | null;
      entries: { path: string; kind: string }[];
    };
    expect(body).toMatchObject({ isRepository: true, branch: 'main', upstream: null });
    expect(body.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: 'a.txt', kind: 'changed' }),
        expect.objectContaining({ path: 'new.txt', kind: 'untracked' }),
      ]),
    );
  });

  it('reports a folder that is not a Git repository without failing', async () => {
    const { app, projectId } = await setup({ repository: false });
    const response = await app.request(`/projects/${projectId}/git/status`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ isRepository: false });
  });

  it('returns 409 when the project has no folder and 404 for an unknown project', async () => {
    const { app, projectId } = await setup({ withFolder: false });
    const unset = await app.request(`/projects/${projectId}/git/status`);
    expect(unset.status).toBe(409);
    expect(await unset.json()).toMatchObject({ error: { code: 'project-folder-unset' } });
    expect((await app.request('/projects/missing/git/status')).status).toBe(404);
  });

  it('commits the listed paths only and reports the new commit', async () => {
    const { app, projectId, folder, home } = await setup();
    await writeFile(join(folder, 'a.txt'), 'changed\n');
    await writeFile(join(folder, 'b.txt'), 'changed too\n');

    const response = await post(app, `/projects/${projectId}/git/commit`, {
      message: '更新 a',
      paths: ['a.txt'],
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ summary: '更新 a', branch: 'main' });
    expect(git(folder, home, 'show', '--name-only', '--format=', 'HEAD')).toBe('a.txt\n');
    expect(git(folder, home, 'status', '--porcelain')).toBe(' M b.txt\n');
  });

  it('rejects empty messages, bad paths and unknown fields without committing', async () => {
    const { app, projectId, folder, home } = await setup();
    await writeFile(join(folder, 'a.txt'), 'changed\n');
    const url = `/projects/${projectId}/git/commit`;

    expect((await post(app, url, { message: '' })).status).toBe(400);
    expect((await post(app, url, { message: 'x', paths: ['--amend'] })).status).toBe(400);
    expect((await post(app, url, { message: 'x', paths: ['../x'] })).status).toBe(400);
    expect((await post(app, url, { message: 'x', paths: ['/etc/passwd'] })).status).toBe(400);
    expect((await post(app, url, { message: 'x', amend: true })).status).toBe(400);
    expect((await post(app, url, { message: 'x', noVerify: true })).status).toBe(400);
    expect(git(folder, home, 'rev-list', '--count', 'HEAD')).toBe('1\n');
  });

  it('answers 409 when there is nothing to commit or the folder is not a repository', async () => {
    const clean = await setup();
    const nothing = await post(clean.app, `/projects/${clean.projectId}/git/commit`, {
      message: 'x',
    });
    expect(nothing.status).toBe(409);
    expect(await nothing.json()).toMatchObject({ error: { code: 'git-nothing-to-commit' } });

    const plain = await setup({ repository: false });
    const notRepository = await post(plain.app, `/projects/${plain.projectId}/git/branches`, {
      name: 'x',
    });
    expect(notRepository.status).toBe(409);
    expect(await notRepository.json()).toMatchObject({ error: { code: 'git-not-repository' } });
  });

  it('creates and switches to a new branch and refuses unsafe or existing names', async () => {
    const { app, projectId, folder, home } = await setup();
    const url = `/projects/${projectId}/git/branches`;

    const created = await post(app, url, { name: 'feat/panel' });
    expect(created.status).toBe(200);
    expect(await created.json()).toEqual({ branch: 'feat/panel' });
    expect(git(folder, home, 'branch', '--show-current')).toBe('feat/panel\n');

    expect((await post(app, url, { name: 'feat/panel' })).status).toBe(409);
    for (const name of ['-x', '--orphan', 'a..b', 'a b']) {
      expect((await post(app, url, { name })).status).toBe(400);
    }
  });

  it('refuses write routes from a non-loopback peer but still serves status', async () => {
    const { app, projectId, folder, home } = await setup({ remote: '192.168.1.20' });
    await writeFile(join(folder, 'a.txt'), 'changed\n');

    for (const [path, body] of [
      ['commit', { message: 'x' }],
      ['branches', { name: 'x' }],
    ] as const) {
      const response = await post(app, `/projects/${projectId}/git/${path}`, body);
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ error: { code: 'git-local-only' } });
    }
    expect(git(folder, home, 'rev-list', '--count', 'HEAD')).toBe('1\n');
    expect(git(folder, home, 'branch', '--show-current')).toBe('main\n');

    expect((await app.request(`/projects/${projectId}/git/status`)).status).toBe(200);
  });

  it('refuses a peer whose address cannot be determined', async () => {
    const { app, projectId } = await setup({ remote: undefined });
    const response = await post(app, `/projects/${projectId}/git/branches`, { name: 'x' });
    expect(response.status).toBe(403);
  });

  it('rejects forged Host or Origin and text/plain bodies before the handler runs', async () => {
    const { app, projectId, folder, home } = await setup();
    await writeFile(join(folder, 'a.txt'), 'changed\n');
    const commit = `/projects/${projectId}/git/commit`;
    const branches = `/projects/${projectId}/git/branches`;

    for (const headers of [
      { Host: 'evil.example:4317', 'Content-Type': 'application/json' },
      { Host: loopbackHost, Origin: 'http://evil.example', 'Content-Type': 'application/json' },
      { Host: loopbackHost, 'Sec-Fetch-Site': 'cross-site', 'Content-Type': 'application/json' },
    ]) {
      for (const url of [commit, branches]) {
        const response = await post(app, url, { message: 'x', name: 'x' }, headers);
        expect(response.status).toBe(403);
        expect(await response.json()).toMatchObject({ error: { code: 'local-request-forbidden' } });
      }
    }
    for (const url of [commit, branches]) {
      const response = await post(
        app,
        url,
        { message: 'x', name: 'x' },
        { Host: loopbackHost, 'Content-Type': 'text/plain' },
      );
      expect(response.status).toBe(415);
    }
    const status = await app.request(`/projects/${projectId}/git/status`, {
      headers: { Host: 'evil.example:4317' },
    });
    expect(status.status).toBe(403);
    expect(git(folder, home, 'rev-list', '--count', 'HEAD')).toBe('1\n');
    expect(git(folder, home, 'branch', '--show-current')).toBe('main\n');
  });
});
