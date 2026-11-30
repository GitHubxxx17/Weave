import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { startServer } from '../src/main.js';
import { createTemporaryDatabaseFile } from './persistence-fixture.js';

const fixture = fileURLToPath(
  new URL('../../../packages/mcp-client/test/fixtures/prompt-server.mjs', import.meta.url),
);
const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup().catch(() => undefined);
});

async function harness() {
  const folder = await mkdtemp(join(tmpdir(), 'weave-mcp-prompts-'));
  cleanups.push(() => rm(folder, { recursive: true, force: true }));
  const database = createTemporaryDatabaseFile();
  const server = await startServer(0, {
    databaseFile: database.filename,
    pluginsDirectory: false,
    environment: {},
  });
  cleanups.push(() => server.stop());
  const base = `http://127.0.0.1:${server.port}`;
  const post = (path: string, value: unknown) =>
    fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(value),
    });
  const commands = async () =>
    ((await (await fetch(`${base}/commands`)).json()) as { commands: Record<string, unknown>[] })
      .commands;
  async function addService(trust: boolean) {
    const created = await (
      await post('/mcp/servers', {
        expectedSequence: 0,
        config: {
          schemaVersion: 1,
          id: 'docs',
          label: 'Docs service',
          transport: 'stdio',
          command: process.execPath,
          args: [fixture],
          cwd: folder,
          env: {},
        },
      })
    ).json();
    if (!trust) return created;
    return (
      await post('/mcp/servers/docs/trust', {
        expectedSequence: created.authoritySequence,
        configDigest: created.servers[0].configDigest,
      })
    ).json();
  }
  return { post, commands, addService };
}

describe('MCP prompts through the Server', () => {
  it('lists nothing for a service that is configured but not trusted', async () => {
    const { commands, addService } = await harness();
    await addService(false);
    expect((await commands()).some((item) => item.source === 'mcp')).toBe(false);
  });

  it('lists after trust, flags reserved names and keeps built-ins first', async () => {
    const { commands, addService } = await harness();
    const trusted = await addService(true);
    expect(trusted.servers[0].state).toBe('loaded');
    const list = await commands();
    const mcp = list.filter((item) => item.source === 'mcp');
    expect(mcp.map((item) => item.qualifiedName)).toEqual([
      'docs:summarize',
      'docs:plain',
      'docs:rich',
      'docs:review',
    ]);
    expect(mcp[0]).toMatchObject({
      name: 'summarize',
      title: 'Summarize a topic',
      kind: 'prompt',
      mcp: {
        serverId: 'docs',
        promptName: 'summarize',
        arguments: [
          { name: 'topic', description: 'What to summarize', required: true },
          { name: 'style' },
        ],
      },
    });
    expect(mcp[0]).not.toHaveProperty('prompt');
    expect(mcp[3]).toMatchObject({ name: 'review', shadowed: true });
    expect(mcp[1]).not.toHaveProperty('shadowed');
    const firstMcp = list.findIndex((item) => item.source === 'mcp');
    expect(list.slice(0, firstMcp).every((item) => item.source !== 'mcp')).toBe(true);
    expect(list.find((item) => item.name === 'review' && item.source === 'builtin')).toBeDefined();
  });

  it('gets a prompt with arguments and validates them against the declaration', async () => {
    const { post, addService } = await harness();
    await addService(true);
    const ok = await post('/mcp/prompts/get', {
      serverId: 'docs',
      name: 'summarize',
      arguments: { topic: 'tides', style: 'brief' },
    });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({
      serverId: 'docs',
      name: 'summarize',
      serverLabel: 'Docs service',
      description: 'Summary prompt',
      messages: [
        {
          role: 'user',
          parts: [{ type: 'text', text: 'Summarize tides in brief style.' }],
        },
      ],
    });
    const rich = await (await post('/mcp/prompts/get', { serverId: 'docs', name: 'rich' })).json();
    expect(rich.messages[1].parts).toEqual([{ type: 'other', kind: 'image' }]);
    expect(JSON.stringify(rich)).not.toContain('aGk=');
    for (const body of [
      { serverId: 'docs', name: 'summarize' },
      { serverId: 'docs', name: 'summarize', arguments: { topic: 't', unknown: 'x' } },
    ]) {
      const refused = await post('/mcp/prompts/get', body);
      expect(refused.status).toBe(400);
      expect((await refused.json()).error.code).toBe('mcp-prompt-invalid-arguments');
    }
  });

  it('refuses unlisted prompts and services that are not trusted', async () => {
    const { post, addService } = await harness();
    await addService(false);
    const untrusted = await post('/mcp/prompts/get', { serverId: 'docs', name: 'plain' });
    expect(untrusted.status).toBe(404);
    expect((await untrusted.json()).error.code).toBe('mcp-prompt-unavailable');
    const { post: post2, addService: add2 } = await harness();
    await add2(true);
    const unlisted = await post2('/mcp/prompts/get', { serverId: 'docs', name: 'missing' });
    expect(unlisted.status).toBe(404);
    expect((await unlisted.json()).error.code).toBe('mcp-prompt-not-listed');
    const unknown = await post2('/mcp/prompts/get', { serverId: 'nope', name: 'plain' });
    expect(unknown.status).toBe(404);
  });

  it('stops listing and serving prompts once trust is revoked', async () => {
    const { post, commands, addService } = await harness();
    const trusted = await addService(true);
    expect((await commands()).some((item) => item.source === 'mcp')).toBe(true);
    const revoked = await (
      await post('/mcp/servers/docs/revoke', {
        expectedSequence: trusted.authoritySequence,
        immediate: true,
      })
    ).json();
    expect(revoked.servers[0].state).toBe('untrusted');
    expect((await commands()).some((item) => item.source === 'mcp')).toBe(false);
    expect((await post('/mcp/prompts/get', { serverId: 'docs', name: 'plain' })).status).toBe(404);
  });
});
