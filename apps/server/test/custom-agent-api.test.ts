import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInMemoryProjectStore } from '@weave/workspace';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { createAgentCatalog } from '../src/agent-catalog.js';
import { AgentDefinitionError, parseAgentFile } from '../src/agent-definition.js';
import { createInMemoryAgentStore, createSqliteAgentStore } from '../src/agent-store.js';

const loopbackHost = '127.0.0.1:4317';
const json = { Host: loopbackHost, 'Content-Type': 'application/json' };
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map((run) => run()));
});

async function scratch(): Promise<string> {
  const directory = await mkdtemp(join(process.env.KIROCREW_SCRATCH ?? tmpdir(), 'weave-agents-'));
  cleanup.push(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

function app(remote = '127.0.0.1') {
  const agentStore = createInMemoryAgentStore();
  const projectStore = createInMemoryProjectStore();
  return {
    projectStore,
    agentStore,
    app: createApp({ status: 'running' } as never, {
      agentStore,
      agentCatalog: createAgentCatalog({ store: agentStore }),
      projectStore,
      agentRemoteAddress: () => remote,
      agentTools: () => [
        { name: 'read_file', description: 'Read', readOnly: true },
        { name: 'edit_file', description: 'Edit', readOnly: false },
      ],
    }),
  };
}

describe('parseAgentFile', () => {
  it('reads the front matter, the list forms of tools and the body as the prompt', () => {
    expect(
      parseAgentFile(
        '---\nname: reviewer\ndisplay-name: "Code reviewer"\ndescription: Reviews diffs\ntools:\n  - read_file\n  - mcp_*\nprovider: p\nmodel: m\nreasoning-effort: high\n---\nBe strict.\n',
        'reviewer',
      ),
    ).toEqual({
      id: 'reviewer',
      displayName: 'Code reviewer',
      description: 'Reviews diffs',
      prompt: 'Be strict.',
      tools: ['read_file', 'mcp_*'],
      provider: 'p',
      model: 'm',
      reasoningEffort: 'high',
    });
    expect(parseAgentFile('---\ntools: read_file, grep\n---\n', 'a').tools).toEqual([
      'read_file',
      'grep',
    ]);
    expect(parseAgentFile('---\ntools: []\n---\n', 'a').tools).toEqual([]);
    expect(parseAgentFile('---\ndescription: x\n---\n', 'a').tools).toBeUndefined();
  });

  it.each([
    ['no front matter', 'just text'],
    ['an unknown key', '---\ntoolz: read_file\n---\n'],
    ['a duplicated key', '---\ndescription: a\ndescription: b\n---\n'],
    ['a name that differs from the file', '---\nname: other\n---\n'],
    ['a widening field', '---\npermission-mode: yolo\n---\n'],
    ['a bad tool pattern', '---\ntools: [rm -rf]\n---\n'],
    ['a model without provider', '---\nmodel: m\n---\n'],
  ])('rejects %s', (_name, text) => {
    expect(() => parseAgentFile(text, 'agent')).toThrow(AgentDefinitionError);
  });
});

describe('Agent store', () => {
  it('keeps user definitions in SQLite and updates them in place', async () => {
    const filename = join(await scratch(), 'state.db');
    const store = createSqliteAgentStore({ filename });
    store.create({ id: 'a', displayName: 'A', description: '', prompt: 'one' });
    expect(() => store.create({ id: 'a', displayName: 'A', description: '', prompt: '' })).toThrow(
      /已存在/,
    );
    store.update({ id: 'a', displayName: 'A2', description: '', prompt: 'two' });
    expect(createSqliteAgentStore({ filename }).list()).toEqual([
      { id: 'a', displayName: 'A2', description: '', prompt: 'two' },
    ]);
    store.remove('a');
    expect(store.get('a')).toBeUndefined();
    expect(() => store.remove('a')).toThrow(/不存在/);
  });
});

describe('Agent catalog', () => {
  it('ignores files that resolve outside .weave/agents', async () => {
    const root = await scratch();
    const folder = join(root, 'project');
    await mkdir(join(folder, '.weave', 'agents'), { recursive: true });
    await writeFile(join(root, 'outside.md'), '---\nname: escape\n---\n');
    await symlink(join(root, 'outside.md'), join(folder, '.weave', 'agents', 'escape.md'));
    const list = await createAgentCatalog({ store: createInMemoryAgentStore() }).list(folder);
    expect(list.agents).toEqual([]);
    expect(list.invalid).toEqual([
      { path: '.weave/agents/escape.md', message: expect.stringContaining('之外') },
    ]);
  });

  it('resolves a definition with its digest and whitelist', async () => {
    const store = createInMemoryAgentStore();
    store.create({ id: 'r', displayName: 'R', description: '', prompt: '', tools: ['grep'] });
    const resolved = await createAgentCatalog({ store }).resolve(undefined, 'r');
    expect(resolved?.ref).toEqual({ id: 'r', digest: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(resolved?.allowTool('grep')).toBe(true);
    expect(resolved?.allowTool('read_file')).toBe(false);
    expect(await createAgentCatalog({ store }).resolve(undefined, 'missing')).toBeUndefined();
  });
});

describe('Agent routes', () => {
  const agent = { id: 'reviewer', displayName: 'Reviewer', tools: ['read_file'] };

  it('creates, lists, updates and deletes user Agents', async () => {
    const { app: server } = app();
    const created = await server.request('/settings/agents', {
      method: 'POST',
      headers: json,
      body: JSON.stringify(agent),
    });
    expect(created.status).toBe(201);
    expect(
      (
        await server.request('/settings/agents', {
          method: 'POST',
          headers: json,
          body: JSON.stringify(agent),
        })
      ).status,
    ).toBe(409);
    const listed = (await (await server.request('/agents', { headers: json })).json()) as {
      agents: { id: string; source: string }[];
    };
    expect(listed.agents).toMatchObject([{ id: 'reviewer', source: 'user' }]);
    const updated = await server.request('/settings/agents/reviewer', {
      method: 'PUT',
      headers: json,
      body: JSON.stringify({ displayName: 'Strict reviewer', prompt: 'Be strict.' }),
    });
    expect(updated.status).toBe(200);
    expect(await updated.json()).toMatchObject({ agent: { displayName: 'Strict reviewer' } });
    expect(
      (
        await server.request('/settings/agents/reviewer', {
          method: 'PUT',
          headers: json,
          body: JSON.stringify({ id: 'other', displayName: 'x' }),
        })
      ).status,
    ).toBe(400);
    expect(
      (await server.request('/settings/agents/reviewer', { method: 'DELETE', headers: json }))
        .status,
    ).toBe(204);
    expect(
      (await server.request('/settings/agents/reviewer', { method: 'DELETE', headers: json }))
        .status,
    ).toBe(404);
  });

  it('lists the current tools sorted by name for the whitelist picker', async () => {
    const { app: server } = app('192.168.1.20');
    const response = await server.request('/agents/tools', { headers: json });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      tools: [
        { name: 'edit_file', description: 'Edit', readOnly: false },
        { name: 'read_file', description: 'Read', readOnly: true },
      ],
    });
    expect(
      (await server.request('/agents/tools', { headers: { Host: 'evil.example:4317' } })).status,
    ).toBe(403);
  });

  it('rejects invalid definitions, including fields that would widen permissions', async () => {
    const { app: server } = app();
    for (const body of [
      { id: 'weave', displayName: 'Default' },
      { id: 'x', displayName: 'X', permissionMode: 'yolo' },
      { id: 'x' },
    ]) {
      const response = await server.request('/settings/agents', {
        method: 'POST',
        headers: json,
        body: JSON.stringify(body),
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: { code: 'agent-invalid' } });
    }
  });

  it('allows writes only from this computer, but still serves the list remotely', async () => {
    const { app: server } = app('192.168.1.20');
    for (const [method, path] of [
      ['POST', '/settings/agents'],
      ['PUT', '/settings/agents/reviewer'],
      ['DELETE', '/settings/agents/reviewer'],
    ] as const) {
      const response = await server.request(path, {
        method,
        headers: json,
        body: JSON.stringify(agent),
      });
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ error: { code: 'agent-local-only' } });
    }
    expect((await server.request('/agents', { headers: json })).status).toBe(200);
  });

  it('rejects forged Host and Origin and text/plain bodies before the route', async () => {
    const { app: server, agentStore } = app();
    for (const headers of [
      { Host: 'evil.example:4317', 'Content-Type': 'application/json' },
      { ...json, Origin: 'http://evil.example' },
    ]) {
      const response = await server.request('/settings/agents', {
        method: 'POST',
        headers,
        body: JSON.stringify(agent),
      });
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ error: { code: 'local-request-forbidden' } });
    }
    const plain = await server.request('/settings/agents', {
      method: 'POST',
      headers: { Host: loopbackHost, 'Content-Type': 'text/plain' },
      body: JSON.stringify(agent),
    });
    expect(plain.status).toBe(415);
    expect(agentStore.list()).toEqual([]);
  });

  it('lists project definitions for a project folder and 404s an unknown project', async () => {
    const { app: server, projectStore } = app();
    const folder = await scratch();
    await mkdir(join(folder, '.weave', 'agents'), { recursive: true });
    await writeFile(join(folder, '.weave', 'agents', 'docs.md'), '---\n---\nWrite docs.\n');
    const project = await projectStore.createProject({
      name: 'P',
      folderName: 'p',
      folderPath: folder,
    });
    const listed = (await (
      await server.request(`/agents?projectId=${project.id}`, { headers: json })
    ).json()) as { agents: unknown[] };
    expect(listed.agents).toMatchObject([
      { id: 'docs', source: 'project', path: '.weave/agents/docs.md', prompt: 'Write docs.' },
    ]);
    expect((await server.request('/agents?projectId=nope', { headers: json })).status).toBe(404);
  });
});
