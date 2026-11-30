import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import type { McpPromptApi } from '../src/mcp-source.js';
import { McpPromptError } from '../src/mcp-source.js';
import type { ServerMcpManager } from '../src/mcp-management-types.js';

const headers = { Host: 'localhost:4317', 'Content-Type': 'application/json' };
const manager = {} as ServerMcpManager;
const outcome = {
  serverLabel: 'Docs',
  description: 'Summary prompt',
  messages: [
    { role: 'user' as const, parts: [{ type: 'text' as const, text: 'Summarize tides.' }] },
    { role: 'assistant' as const, parts: [{ type: 'other' as const, kind: 'image' }] },
  ],
};
function appWith(get: McpPromptApi['get'], studioOrigin?: string) {
  const prompts: McpPromptApi = { list: () => [], get };
  return createApp({ status: 'running' } as never, {
    mcpManager: manager,
    mcpPrompts: prompts,
    studioOrigin,
  });
}
const call = (app: ReturnType<typeof appWith>, body: unknown, extra: Record<string, string> = {}) =>
  app.request('/mcp/prompts/get', {
    method: 'POST',
    headers: { ...headers, ...extra },
    body: JSON.stringify(body),
  });

describe('POST /mcp/prompts/get', () => {
  it('returns the prompt messages with their source', async () => {
    const get = vi.fn(async () => outcome);
    const response = await call(appWith(get), {
      serverId: 'docs',
      name: 'summarize',
      arguments: { topic: 'tides' },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      serverId: 'docs',
      name: 'summarize',
      ...outcome,
    });
    expect(get).toHaveBeenCalledWith('docs', 'summarize', { topic: 'tides' }, expect.any(Object));
  });

  it('is covered by the local request guard', async () => {
    const get = vi.fn(async () => outcome);
    const app = appWith(get, 'http://localhost:5173');
    const body = { serverId: 'docs', name: 'summarize' };
    const plain = await app.request('/mcp/prompts/get', {
      method: 'POST',
      headers: { Host: 'localhost:4317', 'Content-Type': 'text/plain' },
      body: JSON.stringify(body),
    });
    expect(plain.status).toBe(415);
    const forgedHost = await call(app, body, { Host: 'evil.example' });
    expect(forgedHost.status).toBeGreaterThanOrEqual(400);
    expect(forgedHost.status).toBeLessThan(500);
    const forgedOrigin = await call(app, body, { Origin: 'http://evil.example' });
    expect(forgedOrigin.status).toBe(403);
    expect(get).not.toHaveBeenCalled();
    expect((await call(app, body, { Origin: 'http://localhost:5173' })).status).toBe(200);
  });

  it.each([
    ['unknown field', { serverId: 'docs', name: 'a', extra: 1 }],
    ['bad service id', { serverId: 'Docs', name: 'a' }],
    ['qualified prompt name', { serverId: 'docs', name: 'docs:a' }],
    ['non-string argument', { serverId: 'docs', name: 'a', arguments: { x: 1 } }],
    ['too long argument', { serverId: 'docs', name: 'a', arguments: { x: 'y'.repeat(9000) } }],
    ['missing name', { serverId: 'docs' }],
  ])('rejects %s', async (_name, body) => {
    const get = vi.fn(async () => outcome);
    expect((await call(appWith(get), body)).status).toBe(400);
    expect(get).not.toHaveBeenCalled();
  });

  it.each([
    ['mcp-prompt-unavailable', 404],
    ['mcp-prompt-not-listed', 404],
    ['mcp-prompt-invalid-arguments', 400],
    ['mcp-prompt-failed', 502],
  ] as const)('maps %s to HTTP %i without leaking details', async (code, status) => {
    const response = await call(
      appWith(async () => {
        throw new McpPromptError(code);
      }),
      { serverId: 'docs', name: 'a' },
    );
    expect(response.status).toBe(status);
    expect((await response.json()).error.code).toBe(code);
  });

  it('is unavailable when MCP is not composed', async () => {
    const app = createApp({ status: 'running' } as never, {});
    const response = await app.request('/mcp/prompts/get', {
      method: 'POST',
      headers,
      body: JSON.stringify({ serverId: 'docs', name: 'a' }),
    });
    expect(response.status).toBe(404);
  });
});
