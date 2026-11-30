import { SdkError, SdkErrorCode, type Client } from '@modelcontextprotocol/client';
import { McpClientError } from './errors.js';
import { MCP_LIMITS } from './limits.js';
import type { McpPromptResult, McpPromptSnapshot } from './types.js';

function clamp(value: string | undefined, maxBytes: number): string | undefined {
  if (value === undefined || value === '') return undefined;
  if (Buffer.byteLength(value, 'utf8') <= maxBytes) return value;
  let end = Math.min(value.length, maxBytes);
  while (end > 0 && Buffer.byteLength(value.slice(0, end), 'utf8') > maxBytes) end--;
  return value.slice(0, end);
}

const promptNamePattern = /^[^\s:/\\]{1,128}$/;

export interface PromptRequestScope {
  readonly signal: AbortSignal;
  readonly timeoutMs: number;
}

/** Lists prompts with fixed page, count and size limits. Entries with unusable names are skipped. */
export async function listPromptCatalog(
  client: Client,
  scope: () => PromptRequestScope,
): Promise<readonly McpPromptSnapshot[]> {
  if (client.getServerCapabilities()?.prompts === undefined) return [];
  const prompts: McpPromptSnapshot[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < MCP_LIMITS.maxCatalogPages; page++) {
    const current = scope();
    const result = await client.listPrompts(cursor === undefined ? {} : { cursor }, {
      signal: current.signal,
      timeout: current.timeoutMs,
    });
    for (const item of result.prompts) {
      if (
        prompts.length >= MCP_LIMITS.maxPrompts ||
        !promptNamePattern.test(item.name) ||
        seen.has(item.name)
      )
        continue;
      seen.add(item.name);
      const description = clamp(item.description, MCP_LIMITS.maxDescriptionBytes);
      const title = clamp(item.title, MCP_LIMITS.maxResourceNameBytes);
      prompts.push(
        Object.freeze({
          name: item.name,
          ...(title === undefined ? {} : { title }),
          ...(description === undefined ? {} : { description }),
          arguments: Object.freeze(
            (item.arguments ?? []).slice(0, MCP_LIMITS.maxPromptArguments).map((argument) =>
              Object.freeze({
                name: clamp(argument.name, 128) ?? '',
                ...(clamp(argument.description, 512) === undefined
                  ? {}
                  : { description: clamp(argument.description, 512)! }),
                ...(argument.required === true ? { required: true as const } : {}),
              }),
            ),
          ),
        }),
      );
    }
    if (result.nextCursor === undefined || result.nextCursor === cursor) break;
    cursor = result.nextCursor;
  }
  return prompts;
}

/** Runs `prompts/get`. Only text messages keep their text; other content keeps its type. */
export async function getPromptMessages(
  client: Client,
  name: string,
  args: Readonly<Record<string, string>>,
  scope: PromptRequestScope,
): Promise<McpPromptResult> {
  if (client.getServerCapabilities()?.prompts === undefined)
    throw new McpClientError('mcp-call-failed');
  let result;
  try {
    result = await client.getPrompt(
      { name, ...(Object.keys(args).length === 0 ? {} : { arguments: { ...args } }) },
      { signal: scope.signal, timeout: scope.timeoutMs },
    );
  } catch (error) {
    if (scope.signal.aborted) throw scope.signal.reason;
    if (error instanceof SdkError && error.code === SdkErrorCode.InvalidResult)
      throw new McpClientError('mcp-invalid-result');
    throw new McpClientError('mcp-call-failed');
  }
  if (result.messages.length > MCP_LIMITS.maxPromptMessages)
    throw new McpClientError('mcp-invalid-result');
  let bytes = 0;
  const messages = result.messages.map((message) => {
    const content = message.content as { type: string; text?: unknown };
    if (content.type === 'text' && typeof content.text === 'string') {
      bytes += Buffer.byteLength(content.text, 'utf8');
      return { role: message.role, part: { type: 'text' as const, text: content.text } };
    }
    return { role: message.role, part: { type: 'other' as const, kind: String(content.type) } };
  });
  if (bytes > MCP_LIMITS.maxPromptBytes) throw new McpClientError('mcp-invalid-result');
  const description = clamp(result.description, MCP_LIMITS.maxDescriptionBytes);
  return {
    ...(description === undefined ? {} : { description }),
    messages: messages.map(({ role, part }) => ({ role, parts: [part] })),
  };
}
