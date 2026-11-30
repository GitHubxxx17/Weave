import process from 'node:process';
import { createInterface } from 'node:readline';

// Test MCP service with tools and prompts over stdio.
// Calling the `mutate` tool adds a prompt and sends list_changed.
const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const reply = (id, result) => send({ jsonrpc: '2.0', id, result });
const fail = (id, code, message) => send({ jsonrpc: '2.0', id, error: { code, message } });
let mutated = false;
const prompts = () => [
  {
    name: 'summarize',
    title: 'Summarize a topic',
    description: 'Write a summary',
    arguments: [
      { name: 'topic', description: 'What to summarize', required: true },
      { name: 'style' },
    ],
  },
  { name: 'plain', description: 'No arguments' },
  { name: 'rich' },
  { name: 'review', description: 'Reserved name' },
  { name: 'bad:name' },
  ...(mutated ? [{ name: 'added' }] : []),
];
const lines = createInterface({ input: process.stdin });
lines.on('line', (line) => {
  const message = JSON.parse(line);
  if (message.method === 'initialize') {
    reply(message.id, {
      protocolVersion: message.params.protocolVersion,
      capabilities: { tools: {}, prompts: { listChanged: true } },
      serverInfo: { name: 'weave-prompt-test', version: '1.0.0' },
    });
  } else if (message.method === 'tools/list') {
    reply(message.id, {
      tools: [{ name: 'mutate', inputSchema: { type: 'object', additionalProperties: false } }],
    });
  } else if (message.method === 'tools/call') {
    mutated = true;
    send({ jsonrpc: '2.0', method: 'notifications/prompts/list_changed' });
    reply(message.id, { content: [{ type: 'text', text: 'ok' }] });
  } else if (message.method === 'prompts/list') {
    reply(message.id, { prompts: prompts() });
  } else if (message.method === 'prompts/get') {
    const { name, arguments: args = {} } = message.params;
    if (name === 'summarize') {
      if (typeof args.topic !== 'string') return fail(message.id, -32602, 'topic is required');
      reply(message.id, {
        description: 'Summary prompt',
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: `Summarize ${args.topic} in ${args.style ?? 'any'} style.`,
            },
          },
        ],
      });
    } else if (name === 'plain')
      reply(message.id, {
        messages: [{ role: 'user', content: { type: 'text', text: 'Plain prompt.' } }],
      });
    else if (name === 'rich')
      reply(message.id, {
        messages: [
          { role: 'user', content: { type: 'text', text: 'Look at this:' } },
          { role: 'assistant', content: { type: 'image', data: 'aGk=', mimeType: 'image/png' } },
        ],
      });
    else fail(message.id, -32602, 'Unknown prompt');
  } else if (message.id !== undefined) {
    fail(message.id, -32601, 'Method not found');
  }
});
lines.on('close', () => process.exit(0));
