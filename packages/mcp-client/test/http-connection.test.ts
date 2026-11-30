import { afterEach, describe, expect, it } from 'vitest';
import { connectMcpHttp } from '../src/http-connection.js';
import { McpClientError } from '../src/errors.js';
import {
  isAllowedMcpHeaderName,
  isAllowedMcpHeaderValue,
  parseMcpHttpUrl,
} from '../src/url-policy.js';
import type { McpConnection } from '../src/types.js';
// @ts-expect-error The fixture is plain JavaScript.
import { startHttpServer } from './fixtures/http-server.mjs';

interface TestServer {
  readonly url: string;
  readonly origin: string;
  readonly requests: {
    method: string;
    url: string;
    headers: Record<string, string>;
    body: string;
  }[];
  close(): Promise<void>;
}

const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((item) => item.close().catch(() => undefined)));
});

async function start(mode?: string): Promise<TestServer> {
  const server = (await startHttpServer(mode)) as TestServer;
  open.push(server);
  return server;
}
async function connect(
  server: TestServer,
  overrides: Partial<Parameters<typeof connectMcpHttp>[0]> = {},
): Promise<McpConnection> {
  const connection = await connectMcpHttp({
    url: server.url,
    headers: {},
    signal: new AbortController().signal,
    ...overrides,
  });
  open.push(connection);
  return connection;
}

describe('MCP URL policy', () => {
  it('accepts https and loopback http only', () => {
    expect(parseMcpHttpUrl('https://example.com/mcp')?.href).toBe('https://example.com/mcp');
    expect(parseMcpHttpUrl('http://localhost:8080/mcp')).toBeDefined();
    expect(parseMcpHttpUrl('http://127.0.0.1:8080/mcp')).toBeDefined();
    expect(parseMcpHttpUrl('http://[::1]:8080/mcp')).toBeDefined();
    for (const bad of [
      'http://example.com/mcp',
      'http://192.168.1.2/mcp',
      'http://127.0.0.1.example.com/mcp',
      'ftp://example.com/mcp',
      'https://user:pass@example.com/mcp',
      'https://example.com/mcp#frag',
      'not a url',
      `https://example.com/${'a'.repeat(3000)}`,
    ])
      expect(parseMcpHttpUrl(bad), bad).toBeUndefined();
  });

  it('rejects transport-owned header names and unsafe values', () => {
    expect(isAllowedMcpHeaderName('Authorization')).toBe(true);
    expect(isAllowedMcpHeaderName('X-Api-Key')).toBe(true);
    for (const name of ['Host', 'content-type', 'Mcp-Session-Id', 'bad name', 'a:b', ''])
      expect(isAllowedMcpHeaderName(name), name).toBe(false);
    expect(isAllowedMcpHeaderValue('Bearer abc')).toBe(true);
    expect(isAllowedMcpHeaderValue('a\r\nX-Evil: 1')).toBe(false);
    expect(isAllowedMcpHeaderValue('é')).toBe(false);
  });
});

describe('MCP Streamable HTTP connection', () => {
  it('lists tools, sends headers on every request and calls a tool', async () => {
    const server = await start();
    const connection = await connect(server, { headers: { Authorization: 'Bearer token-1' } });
    expect(connection.tools.map((tool) => tool.name)).toEqual(['echo']);
    const result = await connection.callTool(
      'echo',
      { x: 7 },
      { signal: new AbortController().signal },
    );
    expect(result.content).toEqual([{ type: 'text', text: 'echo 7' }]);
    const posts = server.requests.filter((request) => request.method === 'POST');
    expect(posts.length).toBeGreaterThanOrEqual(4);
    for (const request of posts) expect(request.headers.authorization).toBe('Bearer token-1');
  });

  it('refuses addresses the policy rejects before any request', async () => {
    const server = await start();
    for (const url of ['http://example.com/mcp', 'https://u:p@example.com/mcp'])
      await expect(
        connectMcpHttp({ url, headers: {}, signal: new AbortController().signal }),
      ).rejects.toMatchObject({ code: 'mcp-connect-failed' });
    await expect(connect(server, { headers: { Host: 'evil' } })).rejects.toMatchObject({
      code: 'mcp-connect-failed',
    });
    expect(server.requests).toHaveLength(0);
  });

  it('does not follow redirects, including to the same origin', async () => {
    const server = await start('redirect');
    await expect(connect(server)).rejects.toBeInstanceOf(McpClientError);
    expect(server.requests.some((request) => request.url === '/target')).toBe(false);
  });

  it('times out a connection whose catalog never arrives', async () => {
    const server = await start('hang-list');
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 300);
    await expect(connect(server, { signal: controller.signal })).rejects.toMatchObject({
      code: 'mcp-cancelled',
    });
  });

  it('times out a single call', async () => {
    const server = await start('hang-call');
    const connection = await connect(server, { callTimeoutMs: 1000 });
    await expect(
      connection.callTool('echo', { x: 1 }, { signal: new AbortController().signal }),
    ).rejects.toMatchObject({ code: 'mcp-timeout' });
  });

  it('fails a call whose response body exceeds the size limit', async () => {
    const server = await start('huge-call');
    const connection = await connect(server);
    await expect(
      connection.callTool('echo', { x: 1 }, { signal: new AbortController().signal }),
    ).rejects.toBeInstanceOf(McpClientError);
  });

  it('keeps header values out of error text', async () => {
    const server = await start('redirect');
    const secret = 'sk-very-secret-value';
    const failure = await connect(server, { headers: { Authorization: secret } }).catch(
      (error: unknown) => error,
    );
    expect(JSON.stringify(failure)).not.toContain(secret);
    expect(String((failure as Error).message)).not.toContain(secret);
  });
});
