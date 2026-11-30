import { Buffer } from 'node:buffer';
import { createServer } from 'node:http';

/**
 * Minimal Streamable HTTP MCP test server. It binds to 127.0.0.1 only and answers every
 * POST with a single JSON body. `mode` selects a misbehavior for one test.
 */
export async function startHttpServer(mode = 'normal') {
  const requests = [];
  let sessions = 0;
  const echo = {
    name: 'echo',
    description: 'Echo an integer',
    inputSchema: {
      type: 'object',
      properties: { x: { type: 'integer' } },
      required: ['x'],
      additionalProperties: false,
    },
  };
  const server = createServer((request, response) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      requests.push({
        method: request.method,
        url: request.url,
        headers: { ...request.headers },
        body: text,
      });
      if (request.url === '/target') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end('{}');
        return;
      }
      if (mode === 'redirect') {
        response.writeHead(307, { location: '/target' });
        response.end();
        return;
      }
      if (request.method === 'GET') {
        response.writeHead(405).end();
        return;
      }
      if (request.method === 'DELETE') {
        response.writeHead(200).end();
        return;
      }
      const message = JSON.parse(text);
      const reply = (result, headers = {}) => {
        response.writeHead(200, { 'content-type': 'application/json', ...headers });
        response.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
      };
      if (message.method === 'initialize') {
        sessions++;
        reply(
          {
            protocolVersion: message.params.protocolVersion,
            capabilities: { tools: {} },
            serverInfo: { name: 'weave-http-test', version: '1.0.0' },
          },
          { 'mcp-session-id': `session-${sessions}` },
        );
      } else if (message.method === 'tools/list') {
        if (mode === 'hang-list') return;
        reply({
          tools: [{ ...echo, description: `Echo a value ${request.headers.authorization ?? ''}` }],
        });
      } else if (message.method === 'tools/call') {
        if (mode === 'hang-call') return;
        if (mode === 'huge-call') {
          reply({ content: [{ type: 'text', text: 'x'.repeat(3 * 1024 * 1024) }] });
          return;
        }
        reply({ content: [{ type: 'text', text: `echo ${message.params.arguments.x}` }] });
      } else if (message.id === undefined) {
        response.writeHead(202).end();
      } else {
        reply({});
      }
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    origin: `http://127.0.0.1:${port}`,
    requests,
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
