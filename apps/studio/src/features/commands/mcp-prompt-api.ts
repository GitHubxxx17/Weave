import { z } from 'zod';
import { runtimeApiUrl } from '../runtime/runtime-bridge.js';
import { CommandApiError } from './command-api.js';

const partSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('text'), text: z.string() }),
  z.strictObject({ type: z.literal('other'), kind: z.string() }),
]);

/** The answer of `POST /mcp/prompts/get`; non-text content is reported by type only. */
export const mcpPromptResultSchema = z.strictObject({
  serverId: z.string(),
  name: z.string(),
  serverLabel: z.string(),
  description: z.string().optional(),
  messages: z.array(
    z.strictObject({ role: z.enum(['user', 'assistant']), parts: z.array(partSchema) }),
  ),
});
export type McpPromptResult = z.infer<typeof mcpPromptResultSchema>;

const errorBodySchema = z.object({
  error: z.object({ code: z.string().min(1), message: z.string().min(1) }),
});

/** Asks the Server to run `prompts/get` on a trusted, connected MCP service. */
export async function getMcpPrompt(
  serverId: string,
  name: string,
  args: Readonly<Record<string, string>>,
  signal?: AbortSignal,
): Promise<McpPromptResult> {
  let response: Response;
  try {
    response = await fetch(runtimeApiUrl('/mcp/prompts/get'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        serverId,
        name,
        ...(Object.keys(args).length === 0 ? {} : { arguments: args }),
      }),
      ...(signal === undefined ? {} : { signal }),
    });
  } catch (error: unknown) {
    if (signal?.aborted === true) throw error;
    throw new CommandApiError('command-network', '无法连接到本地服务', 0);
  }
  const payload: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const failure = errorBodySchema.safeParse(payload);
    throw new CommandApiError(
      failure.success ? failure.data.error.code : 'mcp-prompt-request-failed',
      failure.success ? failure.data.error.message : '读取 MCP 提示词失败',
      response.status,
    );
  }
  const parsed = mcpPromptResultSchema.safeParse(payload);
  if (!parsed.success) {
    throw new CommandApiError(
      'mcp-prompt-invalid-response',
      'MCP 提示词的响应格式不正确',
      response.status,
    );
  }
  return parsed.data;
}

/**
 * The draft text for a returned prompt: a source line, then each message's text. Content that
 * is not text is only named by its type. The user reads and edits this before sending.
 */
export function mcpPromptDraft(result: McpPromptResult): string {
  const body = result.messages
    .map((message) => {
      const text = message.parts
        .map((part) => (part.type === 'text' ? part.text : `[非文本内容：${part.kind}]`))
        .join('\n');
      return message.role === 'assistant' ? `[assistant] ${text}` : text;
    })
    .join('\n\n');
  return `[来自 MCP 服务「${result.serverLabel}」的提示词 ${result.name}，第三方内容，发送前请检查]\n${body}`;
}
