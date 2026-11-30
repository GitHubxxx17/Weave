import { z } from 'zod';

/** Mirrors the Server contract: the request names the context, the Server captures content. */
export const executionContextKindSchema = z.enum(['git-changes', 'project-tree', 'mcp-resource']);
export type ExecutionContextKind = z.infer<typeof executionContextKindSchema>;

const mcpServerIdSchema = z
  .string()
  .max(24)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
const mcpResourceUriSchema = z
  .string()
  .min(1)
  .refine((value) => new TextEncoder().encode(value).length <= 2048 && !value.includes('\0'));

export const maxMcpResourcesPerMessage = 4;

export const executionContextSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('git-changes') }),
  z.strictObject({ kind: z.literal('project-tree') }),
  z.strictObject({
    kind: z.literal('mcp-resource'),
    serverId: mcpServerIdSchema,
    uri: mcpResourceUriSchema,
  }),
]);
export type ExecutionContext = z.infer<typeof executionContextSchema>;

/** Git changes and the project tree once; MCP resources once per service and URI. */
export function executionContextKey(context: ExecutionContext): string {
  return context.kind === 'mcp-resource'
    ? JSON.stringify([context.kind, context.serverId, context.uri])
    : context.kind;
}

export const executionContextsSchema = z
  .array(executionContextSchema)
  .min(1)
  .max(2 + maxMcpResourcesPerMessage)
  .readonly()
  .refine(
    (contexts) => new Set(contexts.map(executionContextKey)).size === contexts.length,
    'Execution contexts must be unique',
  )
  .refine(
    (contexts) =>
      contexts.filter(({ kind }) => kind === 'mcp-resource').length <= maxMcpResourcesPerMessage,
  );

/** Safe metadata the Server returns for a context it captured at acceptance. */
export const executionContextSummarySchema = z.strictObject({
  kind: executionContextKindSchema,
  serverId: mcpServerIdSchema.optional(),
  uri: mcpResourceUriSchema.optional(),
  capturedAt: z.iso.datetime(),
  byteLength: z.number().int().nonnegative().max(131_072),
  truncated: z.boolean(),
});
export const executionContextSummariesSchema = z
  .array(executionContextSummarySchema)
  .min(1)
  .max(2 + maxMcpResourcesPerMessage)
  .readonly();
export type ExecutionContextSummary = z.infer<typeof executionContextSummarySchema>;

export const executionContextLabels: Readonly<Record<'git-changes' | 'project-tree', string>> = {
  'git-changes': 'Git 变更',
  'project-tree': '项目目录',
};

/** Short chip text: the last path segment of the URI, or the whole URI. */
export function mcpResourceChipLabel(uri: string): string {
  const tail = uri
    .split(/[/?#]/)
    .filter((part) => part !== '')
    .pop();
  return `MCP 资源 · ${tail ?? uri}`;
}

export function executionContextLabel(context: ExecutionContext): string {
  return context.kind === 'mcp-resource'
    ? mcpResourceChipLabel(context.uri)
    : executionContextLabels[context.kind];
}
