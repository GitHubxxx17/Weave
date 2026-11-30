import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { startServer } from '../src/main.js';
import { createSqliteMcpAuthorityStore } from '../src/mcp-authority-store.js';
import {
  computeMcpContentDigest,
  mcpConfigDigestV2,
  mcpServerConfigSchema,
  normalizeMcpServerConfig,
  resolveMcpHeaders,
} from '../src/mcp-environment.js';
// @ts-expect-error The fixture is plain JavaScript.
import { startHttpServer } from './fixtures/mcp-http-server.mjs';

interface RemoteServer {
  readonly url: string;
  readonly requests: { method: string; url: string; headers: Record<string, string> }[];
  close(): Promise<void>;
}
const headers = { 'Content-Type': 'application/json' };
const secret = 'Bearer private-remote-token';
const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup().catch(() => undefined);
});

function httpConfig(url: string, extra: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1 as const,
    id: 'remote',
    label: 'Remote',
    transport: 'http' as const,
    url,
    headers: { Authorization: { fromHostEnv: 'REMOTE_TOKEN' } },
    ...extra,
  };
}

async function harness(mode = 'normal') {
  const remote = (await startHttpServer(mode)) as RemoteServer;
  cleanups.push(() => remote.close());
  const directory = await mkdtemp(join(tmpdir(), 'weave-mcp-http-'));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const environment: Record<string, string | undefined> = { REMOTE_TOKEN: secret };
  const store = createSqliteMcpAuthorityStore({ filename: join(directory, 'weave.sqlite') });
  const server = await startServer(0, {
    dataDirectory: directory,
    pluginsDirectory: false,
    environment,
    mcpAuthorityStore: store,
  });
  cleanups.push(async () => {
    await server.stop();
    await store.close();
  });
  const call = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(`http://127.0.0.1:${server.port}${path}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, text: await response.text() };
  };
  const post = async (path: string, body: unknown) => {
    const result = await call('POST', path, body);
    return { status: result.status, body: JSON.parse(result.text) };
  };
  return { remote, environment, store, server, call, post, directory };
}

describe('MCP http configuration', () => {
  it('canonicalizes the URL and header names and rejects unsafe addresses', async () => {
    const parsed = mcpServerConfigSchema.parse(
      httpConfig('HTTPS://Example.COM:443/mcp', {
        headers: { 'X-Api-Key': { fromHostEnv: 'KEY' } },
      }),
    );
    expect(parsed).toMatchObject({ url: 'https://example.com/mcp', headers: { 'x-api-key': {} } });
    for (const bad of [
      httpConfig('http://example.com/mcp'),
      httpConfig('https://user:pass@example.com/mcp'),
      httpConfig('ftp://example.com/mcp'),
      httpConfig('https://example.com/mcp', { headers: { Host: { fromHostEnv: 'X' } } }),
      httpConfig('https://example.com/mcp', {
        headers: { a: { fromHostEnv: 'X' }, A: { fromHostEnv: 'X' } },
      }),
      httpConfig('https://example.com/mcp', { headers: { a: 'literal-secret' } }),
      httpConfig('https://example.com/mcp', { command: '/bin/sh' }),
    ])
      expect(mcpServerConfigSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    for (const good of ['http://localhost:3000/mcp', 'http://127.0.0.1/x', 'http://[::1]:9/x'])
      expect(mcpServerConfigSchema.safeParse(httpConfig(good)).success, good).toBe(true);
    await expect(normalizeMcpServerConfig(httpConfig('http://example.com/mcp'))).rejects.toThrow();
  });

  it('binds URL, header names and hashed header values into the trust digest', async () => {
    const config = await normalizeMcpServerConfig(httpConfig('https://example.com/mcp'));
    const read = (value: string | undefined) => (name: string) =>
      name === 'REMOTE_TOKEN' ? value : undefined;
    const digest = async (candidate = config, value: string | null = 'one') =>
      mcpConfigDigestV2(
        candidate,
        await computeMcpContentDigest(candidate, { readHostVariable: read(value ?? undefined) }),
      );
    const base = await digest();
    expect(await digest()).toBe(base);
    expect(await digest(config, 'two')).not.toBe(base);
    expect(await digest(config, null)).not.toBe(base);
    const moved = await normalizeMcpServerConfig(httpConfig('https://example.com/other'));
    expect(await digest(moved)).not.toBe(base);
    const renamed = await normalizeMcpServerConfig(
      httpConfig('https://example.com/mcp', {
        headers: { 'X-Token': { fromHostEnv: 'REMOTE_TOKEN' } },
      }),
    );
    expect(await digest(renamed)).not.toBe(base);
    expect(base).not.toContain('one');
    expect(
      JSON.stringify(await computeMcpContentDigest(config, { readHostVariable: read('one') })),
    ).not.toContain('one');
  });

  it('resolves header values from the host environment and refuses unsafe values', async () => {
    const config = await normalizeMcpServerConfig(httpConfig('https://example.com/mcp'));
    expect(resolveMcpHeaders(config, { readHostVariable: () => 'Bearer abc' })).toMatchObject({
      headers: { authorization: 'Bearer abc' },
      redactValues: ['Bearer abc'],
    });
    expect(() => resolveMcpHeaders(config, { readHostVariable: () => undefined })).toThrow();
    expect(() => resolveMcpHeaders(config, { readHostVariable: () => 'a\r\nX: 1' })).toThrow();
  });
});

describe('MCP remote service through the Server', () => {
  it('connects only after trust, sends the header and never exposes its value', async () => {
    const { remote, post, call, store } = await harness();
    const created = await post('/mcp/servers', {
      expectedSequence: 0,
      config: httpConfig(remote.url),
    });
    expect(created.status).toBe(200);
    expect(remote.requests).toHaveLength(0);
    expect(created.body.servers[0]).toMatchObject({
      state: 'untrusted',
      config: { transport: 'http', headers: { authorization: { fromHostEnv: 'REMOTE_TOKEN' } } },
    });
    const trusted = await post('/mcp/servers/remote/trust', {
      expectedSequence: created.body.authoritySequence,
      configDigest: created.body.servers[0].configDigest,
    });
    expect(trusted.status).toBe(200);
    expect(trusted.body.servers[0]).toMatchObject({ state: 'loaded', tools: [{ name: 'echo' }] });
    const posts = remote.requests.filter((request) => request.method === 'POST');
    expect(posts.length).toBeGreaterThan(0);
    for (const request of posts) expect(request.headers.authorization).toBe(secret);

    const snapshot = await call('GET', '/mcp');
    expect(snapshot.text).not.toContain('private-remote-token');
    expect(JSON.stringify(trusted.body)).not.toContain('private-remote-token');
    expect(trusted.body.servers[0].tools[0].description).toBe('Echo a value [REDACTED]');
    expect(JSON.stringify((await store.read()).events)).not.toContain('private-remote-token');
  });

  it('marks the service changed when a header value changes and when the URL is edited', async () => {
    const { remote, environment, post, call } = await harness();
    const created = await post('/mcp/servers', {
      expectedSequence: 0,
      config: httpConfig(remote.url),
    });
    const trusted = await post('/mcp/servers/remote/trust', {
      expectedSequence: created.body.authoritySequence,
      configDigest: created.body.servers[0].configDigest,
    });
    expect(trusted.body.servers[0].state).toBe('loaded');

    environment.REMOTE_TOKEN = 'Bearer rotated';
    const reloaded = await post('/mcp/reload', {
      expectedSequence: trusted.body.authoritySequence,
    });
    expect(reloaded.body.servers[0].state).toBe('changed');
    expect(reloaded.body.servers[0].issue).toMatchObject({ code: 'mcp-content-changed' });
    expect(JSON.stringify(reloaded.body)).not.toContain('rotated');

    environment.REMOTE_TOKEN = secret;
    const edited = await call('PUT', '/mcp/servers/remote', {
      expectedSequence: reloaded.body.authoritySequence,
      config: httpConfig(`${remote.url}?v=2`),
    });
    expect(edited.status).toBe(200);
    const body = JSON.parse(edited.text);
    expect(body.servers[0].state).toBe('changed');
    expect(body.servers[0].config.url).toContain('?v=2');
  });

  it('rejects an address the policy forbids', async () => {
    const { post } = await harness();
    const rejected = await post('/mcp/servers', {
      expectedSequence: 0,
      config: httpConfig('http://example.com/mcp'),
    });
    expect(rejected.status).toBe(400);
    expect(rejected.body.error.code).toBe('mcp-invalid');
  });

  it('reports a failed connection without leaking the header value', async () => {
    const { remote, post } = await harness('redirect');
    const created = await post('/mcp/servers', {
      expectedSequence: 0,
      config: httpConfig(remote.url),
    });
    const trusted = await post('/mcp/servers/remote/trust', {
      expectedSequence: created.body.authoritySequence,
      configDigest: created.body.servers[0].configDigest,
    });
    expect(trusted.body.servers[0].state).toBe('failed');
    expect(JSON.stringify(trusted.body)).not.toContain('private-remote-token');
    expect(remote.requests.some((request) => request.url === '/target')).toBe(false);
  });
});
