import { StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { z } from 'zod';
import { connectWithTransport } from './connection-core.js';
import { McpClientError } from './errors.js';
import { MCP_LIMITS } from './limits.js';
import { isAllowedMcpHeaderName, isAllowedMcpHeaderValue, parseMcpHttpUrl } from './url-policy.js';
import type { ConnectMcpHttpOptions, McpConnection } from './types.js';

const headersSchema = z.record(z.string(), z.string()).superRefine((headers, context) => {
  const names = new Set<string>();
  const entries = Object.entries(headers);
  if (entries.length > MCP_LIMITS.maxHttpHeaders) context.addIssue({ code: 'custom' });
  for (const [name, value] of entries) {
    const lower = name.toLowerCase();
    if (!isAllowedMcpHeaderName(name) || !isAllowedMcpHeaderValue(value) || names.has(lower))
      context.addIssue({ code: 'custom' });
    names.add(lower);
  }
});
const optionsSchema = z.object({
  url: z.string().refine((value) => parseMcpHttpUrl(value) !== undefined),
  headers: headersSchema,
  signal: z.instanceof(AbortSignal),
  onStale: z.custom<() => void>((value) => typeof value === 'function').optional(),
  onClosed: z.custom<() => void>((value) => typeof value === 'function').optional(),
  onResourcesChanged: z.custom<() => void>((value) => typeof value === 'function').optional(),
  onPromptsChanged: z.custom<() => void>((value) => typeof value === 'function').optional(),
  callTimeoutMs: z.number().int().min(1000).max(600_000).optional(),
});

/** Fails a request-response stream that delivers more than the allowed number of bytes. */
function limitBody(response: Response, limit: number): Response {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > limit) {
    void response.body?.cancel().catch(() => {});
    throw new McpClientError('mcp-invalid-result');
  }
  if (response.body === null) return response;
  let seen = 0;
  const counted = response.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        seen += chunk.byteLength;
        if (seen > limit) controller.error(new McpClientError('mcp-invalid-result'));
        else controller.enqueue(chunk);
      },
    }),
  );
  return new Response(counted, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

/**
 * Streamable HTTP connection. Redirects are never followed (a redirect fails the request),
 * and responses to requests the client sends are size-limited. Header values are held only
 * in the transport and never copied into errors.
 */
export async function connectMcpHttp(launchOptions: ConnectMcpHttpOptions): Promise<McpConnection> {
  let options: z.infer<typeof optionsSchema>;
  try {
    const parsed = optionsSchema.safeParse(launchOptions);
    if (!parsed.success) throw new McpClientError('mcp-connect-failed');
    options = parsed.data;
  } catch {
    throw new McpClientError('mcp-connect-failed');
  }
  if (options.signal.aborted) throw new McpClientError('mcp-cancelled');
  const url = parseMcpHttpUrl(options.url)!;
  const guardedFetch = async (input: string | URL, init?: RequestInit): Promise<Response> => {
    const response = await fetch(input, { ...init, redirect: 'error' });
    return init?.method === 'POST'
      ? limitBody(response, MCP_LIMITS.maxHttpResponseBytes)
      : response;
  };
  const transport = new StreamableHTTPClientTransport(url, {
    requestInit: { headers: { ...options.headers }, redirect: 'error' },
    fetch: guardedFetch,
    redirectPolicy: 'same-origin',
    reconnectionOptions: {
      initialReconnectionDelay: 1000,
      maxReconnectionDelay: 10_000,
      reconnectionDelayGrowFactor: 2,
      maxRetries: 2,
    },
  });
  return connectWithTransport(options, transport);
}
