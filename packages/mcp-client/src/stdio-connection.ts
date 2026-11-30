import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { types } from 'node:util';
import { z } from 'zod';
import { connectWithTransport } from './connection-core.js';
import { McpClientError } from './errors.js';
import { MCP_LIMITS } from './limits.js';
import type { ConnectMcpOptions, McpConnection } from './types.js';

const environmentSchema = z.unknown().transform((input, context): Record<string, string> => {
  try {
    if (
      input === null ||
      typeof input !== 'object' ||
      types.isProxy(input) ||
      Array.isArray(input) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(input))
    )
      throw new Error();
    const env: Record<string, string> = {};
    for (const key of Reflect.ownKeys(input)) {
      if (typeof key !== 'string') throw new Error();
      const descriptor = Object.getOwnPropertyDescriptor(input, key);
      if (
        !descriptor?.enumerable ||
        !('value' in descriptor) ||
        typeof descriptor.value !== 'string'
      )
        throw new Error();
      Object.defineProperty(env, key, {
        value: descriptor.value,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return env;
  } catch {
    context.addIssue({ code: 'custom', message: 'Invalid resolved MCP environment.' });
    return z.NEVER;
  }
});
const launchOptionsSchema = z.object({
  command: z.string().min(1),
  args: z.array(z.string()),
  cwd: z.string().min(1),
  env: environmentSchema,
  signal: z.instanceof(AbortSignal),
  onStale: z.custom<() => void>((value) => typeof value === 'function').optional(),
  onClosed: z.custom<() => void>((value) => typeof value === 'function').optional(),
  onResourcesChanged: z.custom<() => void>((value) => typeof value === 'function').optional(),
  onPromptsChanged: z.custom<() => void>((value) => typeof value === 'function').optional(),
  callTimeoutMs: z.number().int().min(1000).max(600_000).optional(),
});

export async function connectMcp(launchOptions: ConnectMcpOptions): Promise<McpConnection> {
  let options: z.infer<typeof launchOptionsSchema>;
  try {
    const parsedOptions = launchOptionsSchema.safeParse(launchOptions);
    if (!parsedOptions.success) throw new McpClientError('mcp-connect-failed');
    options = parsedOptions.data;
  } catch {
    throw new McpClientError('mcp-connect-failed');
  }
  if (options.signal.aborted) throw new McpClientError('mcp-cancelled');
  let stderrBytes = 0;
  const transport = new StdioClientTransport({
    command: options.command,
    args: [...options.args],
    cwd: options.cwd,
    env: { ...options.env },
    stderr: 'pipe',
    maxBufferSize: MCP_LIMITS.maxBufferBytes,
  });
  transport.stderr?.on('data', (chunk: Buffer | string) => {
    stderrBytes += Buffer.isBuffer(chunk) ? chunk.byteLength : Buffer.byteLength(chunk);
  });
  return connectWithTransport(options, transport, () => stderrBytes);
}
