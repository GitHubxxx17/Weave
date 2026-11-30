import { z } from 'zod';

/** Upper bounds shared by the Server capture and the durable snapshot schema. */
export const executionContextLimits = {
  /** `git status` plus `git diff HEAD`, UTF-8 bytes. */
  gitChangesBytes: 131_072,
  /** Project file list, UTF-8 bytes. */
  projectTreeBytes: 65_536,
  projectTreeEntries: 2000,
  /** One attached MCP resource, UTF-8 bytes of text (or of the metadata note). */
  mcpResourceBytes: 65_536,
  /** MCP resources attached to one message. */
  mcpResourcesPerMessage: 4,
} as const;

const mcpServerIdSchema = z
  .string()
  .max(24)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
/** A resource URI as listed by a trusted MCP service. */
export const mcpResourceUriSchema = z
  .string()
  .min(1)
  .refine((value) => new TextEncoder().encode(value).length <= 2048 && !value.includes('\0'));

/**
 * A workspace context the Server captures when it accepts an execution. The
 * request names only the kind; content and authority stay on the Server.
 */
export const executionContextSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('git-changes') }).strict(),
  z.object({ kind: z.literal('project-tree') }).strict(),
  z
    .object({
      kind: z.literal('mcp-resource'),
      serverId: mcpServerIdSchema,
      uri: mcpResourceUriSchema,
    })
    .strict(),
]);
export type ExecutionContext = z.infer<typeof executionContextSchema>;

/** Identity of one context: git changes and the project tree once, MCP resources per URI. */
export function executionContextKey(context: ExecutionContext): string {
  return context.kind === 'mcp-resource'
    ? JSON.stringify([context.kind, context.serverId, context.uri])
    : context.kind;
}

/** At most one entry per identity; at most four MCP resources. */
export const executionContextsSchema = z
  .array(executionContextSchema)
  .min(1)
  .max(2 + executionContextLimits.mcpResourcesPerMessage)
  .readonly()
  .refine(
    (contexts) => new Set(contexts.map(executionContextKey)).size === contexts.length,
    'Execution contexts must be unique',
  )
  .refine(
    (contexts) =>
      contexts.filter(({ kind }) => kind === 'mcp-resource').length <=
      executionContextLimits.mcpResourcesPerMessage,
    'Too many MCP resources',
  );

/** Safe metadata for a captured context; the captured text stays internal. */
export const executionContextSummarySchema = z
  .object({
    kind: z.enum(['git-changes', 'project-tree', 'mcp-resource']),
    /** Present for `mcp-resource` only. */
    serverId: mcpServerIdSchema.optional(),
    uri: mcpResourceUriSchema.optional(),
    capturedAt: z.iso.datetime(),
    byteLength: z.number().int().nonnegative().max(executionContextLimits.gitChangesBytes),
    truncated: z.boolean(),
  })
  .strict();
export type ExecutionContextSummary = z.infer<typeof executionContextSummarySchema>;
