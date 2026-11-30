import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { connectMcp } from '../src/stdio-connection.js';
import type { McpConnection } from '../src/types.js';

const fixture = fileURLToPath(new URL('./fixtures/prompt-server.mjs', import.meta.url));
const open: McpConnection[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((connection) => connection.close()));
});

async function connect(onPromptsChanged?: () => void): Promise<McpConnection> {
  const connection = await connectMcp({
    command: process.execPath,
    args: [fixture],
    cwd: process.cwd(),
    env: {},
    signal: new AbortController().signal,
    ...(onPromptsChanged === undefined ? {} : { onPromptsChanged }),
  });
  open.push(connection);
  return connection;
}
const signal = () => new AbortController().signal;

describe('MCP prompts', () => {
  it('lists prompts with their arguments and skips names that cannot be commands', async () => {
    const connection = await connect();
    expect(connection.prompts?.map((prompt) => prompt.name)).toEqual([
      'summarize',
      'plain',
      'rich',
      'review',
    ]);
    expect(connection.prompts?.[0]).toEqual({
      name: 'summarize',
      title: 'Summarize a topic',
      description: 'Write a summary',
      arguments: [
        { name: 'topic', description: 'What to summarize', required: true },
        { name: 'style' },
      ],
    });
    expect(connection.prompts?.[1]?.arguments).toEqual([]);
  });

  it('returns message text and reports other content by type only', async () => {
    const connection = await connect();
    expect(
      await connection.getPrompt!(
        'summarize',
        { topic: 'tides', style: 'brief' },
        { signal: signal() },
      ),
    ).toEqual({
      description: 'Summary prompt',
      messages: [
        {
          role: 'user',
          parts: [{ type: 'text', text: 'Summarize tides in brief style.' }],
        },
      ],
    });
    const rich = await connection.getPrompt!('rich', {}, { signal: signal() });
    expect(rich.messages[1]).toEqual({
      role: 'assistant',
      parts: [{ type: 'other', kind: 'image' }],
    });
    expect(JSON.stringify(rich)).not.toContain('aGk=');
  });

  it('refuses unlisted prompts and surfaces a service error safely', async () => {
    const connection = await connect();
    await expect(connection.getPrompt!('missing', {}, { signal: signal() })).rejects.toMatchObject({
      code: 'mcp-invalid-input',
    });
    await expect(
      connection.getPrompt!('summarize', {}, { signal: signal() }),
    ).rejects.toMatchObject({ code: expect.stringMatching(/^mcp-/) });
  });

  it('refreshes the list on a list-changed notification', async () => {
    const changed = vi.fn();
    const connection = await connect(changed);
    await connection.callTool('mutate', {}, { signal: signal() });
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
    expect(connection.prompts?.map((prompt) => prompt.name)).toContain('added');
  });
});
