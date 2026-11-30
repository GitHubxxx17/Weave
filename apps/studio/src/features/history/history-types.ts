import { z } from 'zod';

const identifierSchema = z.string().min(1);
const countSchema = z.number().int().nonnegative();

/** Statuses the Server derives for one execution row. */
export const historyStatusSchema = z.enum([
  'completed',
  'failed',
  'stopped',
  'step-limit',
  'running',
  'queued',
]);
export type HistoryStatus = z.infer<typeof historyStatusSchema>;

const entryShape = {
  executionId: identifierSchema,
  sessionId: identifierSchema,
  turnId: identifierSchema,
  userMessageId: identifierSchema,
  projectId: identifierSchema,
  projectName: identifierSchema,
  sessionTitle: z.string(),
  sessionArchived: z.boolean(),
  createdAt: z.iso.datetime(),
  preview: z.string(),
  status: historyStatusSchema,
  durationMs: countSchema.optional(),
  provider: identifierSchema.optional(),
  model: identifierSchema.optional(),
  agentId: identifierSchema.optional(),
  usage: z
    .strictObject({
      inputTokens: countSchema.optional(),
      outputTokens: countSchema.optional(),
      totalTokens: countSchema.optional(),
    })
    .optional(),
  toolCalls: countSchema,
  failedToolCalls: countSchema,
};

/** A sub-task execution shown under its parent execution. */
export const historyChildSchema = z.strictObject({
  ...entryShape,
  taskId: identifierSchema,
  title: z.string(),
});

/** One top-level execution row with its sub-task executions. */
export const historyItemSchema = z.strictObject({
  ...entryShape,
  children: z.array(historyChildSchema),
});

/** The response of `GET /executions`. */
export const historyPageSchema = z.strictObject({
  items: z.array(historyItemSchema),
  nextCursor: z
    .string()
    .min(1)
    .max(600)
    .regex(/^[A-Za-z0-9_-]+$/)
    .optional(),
});

export type HistoryChild = z.infer<typeof historyChildSchema>;
export type HistoryItem = z.infer<typeof historyItemSchema>;
export type HistoryPage = z.infer<typeof historyPageSchema>;
/** The fields shared by top-level and sub-task rows. */
export type HistoryEntry = HistoryItem | HistoryChild;

/** Query accepted by `GET /executions`. */
export interface HistoryQuery {
  readonly cursor?: string;
  readonly limit?: number;
  readonly projectId?: string;
  readonly status?: HistoryStatus;
  readonly since?: string;
}

/** Time ranges offered by the history filter bar. */
export type HistoryRange = 'today' | '7d' | '30d' | 'all';
