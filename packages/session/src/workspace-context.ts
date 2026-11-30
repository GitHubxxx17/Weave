import { createHash } from 'node:crypto';
import {
  executionContextKey,
  executionContextLimits,
  mcpResourceUriSchema,
  type ExecutionContext,
  type ExecutionContextSummary,
} from '@weave/protocol';
import { z } from 'zod';

const digestSchema = z.string().regex(/^[0-9a-f]{64}$/);

const snapshotFields = {
  capturedAt: z.iso.datetime(),
  content: z.string(),
  byteLength: z.number().int().nonnegative(),
  truncated: z.boolean(),
  sha256: digestSchema,
};

function exactText(snapshot: {
  readonly content: string;
  readonly byteLength: number;
  readonly sha256: string;
}): boolean {
  if (snapshot.content.includes('\0')) return false;
  const bytes = Buffer.from(snapshot.content, 'utf8');
  return (
    bytes.length === snapshot.byteLength &&
    createHash('sha256').update(bytes).digest('hex') === snapshot.sha256
  );
}

const gitChangesSnapshotSchema = z
  .object({ kind: z.literal('git-changes'), ...snapshotFields })
  .strict()
  .refine(
    (snapshot) =>
      snapshot.byteLength <= executionContextLimits.gitChangesBytes && exactText(snapshot),
    'Git changes snapshot must preserve exact UTF-8 bytes within the size limit',
  );

const projectTreeSnapshotSchema = z
  .object({
    kind: z.literal('project-tree'),
    ...snapshotFields,
    entryCount: z.number().int().nonnegative().max(executionContextLimits.projectTreeEntries),
  })
  .strict()
  .refine(
    (snapshot) =>
      snapshot.byteLength <= executionContextLimits.projectTreeBytes && exactText(snapshot),
    'Project tree snapshot must preserve exact UTF-8 bytes within the size limit',
  );

/**
 * An MCP resource read once when the message was accepted. Binary payloads are
 * kept as a metadata note only (`contentKind: 'metadata'`).
 */
const mcpResourceSnapshotSchema = z
  .object({
    kind: z.literal('mcp-resource'),
    serverId: z
      .string()
      .max(24)
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
    serverLabel: z.string().min(1).max(80),
    uri: mcpResourceUriSchema,
    name: z.string().max(256).optional(),
    mimeType: z.string().max(128).optional(),
    contentKind: z.enum(['text', 'metadata']),
    ...snapshotFields,
  })
  .strict()
  .refine(
    (snapshot) =>
      snapshot.byteLength <= executionContextLimits.mcpResourceBytes && exactText(snapshot),
    'MCP resource snapshot must preserve exact UTF-8 bytes within the size limit',
  );

const contextSnapshotSchema = z.discriminatedUnion('kind', [
  gitChangesSnapshotSchema,
  projectTreeSnapshotSchema,
  mcpResourceSnapshotSchema,
]);
export type CapturedContextSnapshot = z.infer<typeof contextSnapshotSchema>;

/** The single durable copy of the workspace contexts captured before acceptance. */
export const capturedWorkspaceContextSchema = z
  .object({
    version: z.literal(1),
    projectId: z.string().min(1).max(240),
    snapshots: z
      .array(contextSnapshotSchema)
      .min(1)
      .max(2 + executionContextLimits.mcpResourcesPerMessage)
      .readonly(),
  })
  .strict()
  .refine(
    ({ snapshots }) => new Set(snapshots.map(snapshotKey)).size === snapshots.length,
    'Captured workspace context must be unique',
  );
export type CapturedWorkspaceContext = z.infer<typeof capturedWorkspaceContextSchema>;

function snapshotKey(snapshot: CapturedContextSnapshot): string {
  return executionContextKey(
    snapshot.kind === 'mcp-resource'
      ? { kind: 'mcp-resource', serverId: snapshot.serverId, uri: snapshot.uri }
      : { kind: snapshot.kind },
  );
}

/** Whether the captured contexts are exactly the requested contexts, in order. */
export function workspaceContextMatches(
  requested: readonly ExecutionContext[],
  captured: CapturedWorkspaceContext,
): boolean {
  return (
    requested.length === captured.snapshots.length &&
    requested.every((context, index) => {
      const snapshot = captured.snapshots[index];
      return snapshot !== undefined && executionContextKey(context) === snapshotKey(snapshot);
    })
  );
}

export function workspaceContextSummaries(
  context: CapturedWorkspaceContext,
): readonly ExecutionContextSummary[] {
  return context.snapshots.map((snapshot) => ({
    kind: snapshot.kind,
    ...(snapshot.kind === 'mcp-resource' ? { serverId: snapshot.serverId, uri: snapshot.uri } : {}),
    capturedAt: snapshot.capturedAt,
    byteLength: snapshot.byteLength,
    truncated: snapshot.truncated,
  }));
}
