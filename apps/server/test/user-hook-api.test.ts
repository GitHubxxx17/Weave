import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { createSqliteUserHookStore } from '../src/user-hook-store.js';

const host = '127.0.0.1:4317';
const json = { 'Content-Type': 'application/json', Host: host };

async function setup(remote: string | undefined = '127.0.0.1') {
  const directory = await mkdtemp(join(process.env.KIROCREW_SCRATCH ?? tmpdir(), 'hook-api-'));
  const filename = join(directory, 'weave.sqlite');
  await writeFile(filename, '');
  const store = createSqliteUserHookStore({ filename });
  const app = createApp({ status: 'running' } as never, {
    userHookStore: store,
    userHookRemoteAddress: () => remote,
    userHookEnvironment: () => ({ PATH: process.env.PATH, API_TOKEN: 'secret', KEEP: 'yes' }),
    userHookTestDirectory: directory,
  });
  const call = (method: string, path: string, body?: unknown, headers = json) =>
    app.request(`http://${host}${path}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  return { app, call, store, directory };
}

const sample = { name: '检查', event: 'preToolUse', matcher: 'git_*', command: 'echo hi' };

describe('/settings/hooks', () => {
  it('lists, creates, replaces and deletes Hooks', async () => {
    const { call } = await setup();
    expect(await (await call('GET', '/settings/hooks')).json()).toEqual({ hooks: [] });

    const created = await call('POST', '/settings/hooks', sample);
    expect(created.status).toBe(201);
    const hook = (await created.json()) as { id: string };
    expect(hook).toMatchObject({ ...sample, timeoutSeconds: 10, onError: 'allow', enabled: true });

    const replaced = await call('PUT', `/settings/hooks/${hook.id}`, {
      ...sample,
      name: '改名',
      enabled: false,
      timeoutSeconds: 20,
    });
    expect(replaced.status).toBe(200);
    expect(await (await call('GET', '/settings/hooks')).json()).toMatchObject({
      hooks: [{ id: hook.id, name: '改名', enabled: false, timeoutSeconds: 20 }],
    });

    expect((await call('DELETE', `/settings/hooks/${hook.id}`)).status).toBe(200);
    expect((await call('DELETE', `/settings/hooks/${hook.id}`)).status).toBe(404);
    expect((await call('PUT', '/settings/hooks/missing', sample)).status).toBe(404);
  });

  it('rejects invalid Hooks', async () => {
    const { call } = await setup();
    for (const bad of [
      { ...sample, event: 'nope' },
      { ...sample, timeoutSeconds: 61 },
      { ...sample, command: '  ' },
      { ...sample, extra: 1 },
      { ...sample, id: 'client-chosen' },
    ]) {
      const response = await call('POST', '/settings/hooks', bad);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: { code: 'user-hook-invalid' } });
    }
  });

  it('answers writes and trial runs from a non-loopback peer with user-hook-local-only', async () => {
    const { call, store } = await setup('192.168.1.20');
    const created = store.create(sample);
    const attempts: [string, string, unknown?][] = [
      ['POST', '/settings/hooks', sample],
      ['PUT', `/settings/hooks/${created.id}`, sample],
      ['DELETE', `/settings/hooks/${created.id}`],
      ['POST', `/settings/hooks/${created.id}/test`, {}],
    ];
    for (const [method, path, body] of attempts) {
      const response = await call(method, path, body);
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ error: { code: 'user-hook-local-only' } });
    }
    expect(store.list()).toHaveLength(1);
    // Reading the list stays available to an authorized LAN client.
    expect((await call('GET', '/settings/hooks')).status).toBe(200);
  });

  it('is covered by the global local request guard', async () => {
    const { app, store } = await setup();
    const created = store.create(sample);
    for (const [name, headers] of [
      ['rebinding Host', { Host: 'evil.example:4317' }],
      ['cross-site Origin', { Host: host, Origin: 'http://evil.example' }],
    ] as const) {
      for (const [method, path] of [
        ['GET', '/settings/hooks'],
        ['POST', '/settings/hooks'],
        ['POST', `/settings/hooks/${created.id}/test`],
      ] as const) {
        const response = await app.request(`http://${host}${path}`, {
          method,
          headers: { ...json, ...headers },
          ...(method === 'POST' ? { body: '{}' } : {}),
        });
        expect(response.status, `${name} ${method} ${path}`).toBe(403);
      }
    }
    const textPlain = await app.request(`http://${host}/settings/hooks`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain', Host: host },
      body: JSON.stringify(sample),
    });
    expect(textPlain.status).toBe(415);
    expect(store.list()).toHaveLength(1);
  });

  it('trial-runs a Hook with a sample input, reporting output, exit code and verdict', async () => {
    const { call, store, directory } = await setup();
    const ok = store.create({
      ...sample,
      command: 'cat; echo "out:$WEAVE_HOOK_EVENT:${API_TOKEN:-none}:$KEEP"; echo warn >&2',
    });
    const result = (await (await call('POST', `/settings/hooks/${ok.id}/test`, {})).json()) as {
      input: { event: string; toolName: string; projectDir: string };
      stdout: string;
      stderr: string;
      exitCode: number;
      outcome: string;
    };
    expect(result).toMatchObject({ exitCode: 0, outcome: 'ok', stderr: 'warn\n' });
    expect(result.input).toMatchObject({
      event: 'preToolUse',
      toolName: 'write_file',
      projectDir: directory,
    });
    expect(result.stdout).toContain('"schemaVersion":1');
    expect(result.stdout).toContain('out:preToolUse:none:yes');

    const blocking = store.create({ ...sample, command: 'echo 不行 >&2; exit 2' });
    expect(
      await (await call('POST', `/settings/hooks/${blocking.id}/test`, {})).json(),
    ).toMatchObject({ exitCode: 2, outcome: 'blocked', reason: '不行' });

    const slow = store.create({ ...sample, command: 'sleep 5', timeoutSeconds: 1 });
    expect(await (await call('POST', `/settings/hooks/${slow.id}/test`, {})).json()).toMatchObject({
      timedOut: true,
      outcome: 'warned',
    });

    expect((await call('POST', '/settings/hooks/missing/test', {})).status).toBe(404);
    expect((await call('POST', `/settings/hooks/${ok.id}/test`, { x: 1 })).status).toBe(400);
  });

  it('answers 503 when no store is configured', async () => {
    const app = createApp({ status: 'running' } as never, {});
    const response = await app.request(`http://${host}/settings/hooks`, {
      headers: { Host: host },
    });
    expect(response.status).toBe(503);
  });
});
