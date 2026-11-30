import { z } from 'zod';

const nonEmptyStringSchema = z.string().min(1);
const tokenCountSchema = z.number().int().nonnegative().safe();

/** Why a model-summary compaction ran. */
export const compactionTriggerSchema = z.enum(['auto', 'overflow', 'manual']);
export type CompactionTrigger = z.infer<typeof compactionTriggerSchema>;

/** Provider-reported usage of the summary call; unknown provider fields are dropped. */
const compactionUsageSchema = z.object({
  inputTokens: tokenCountSchema.optional(),
  outputTokens: tokenCountSchema.optional(),
  totalTokens: tokenCountSchema.optional(),
  cacheReadTokens: tokenCountSchema.optional(),
  cacheWriteTokens: tokenCountSchema.optional(),
  reasoningTokens: tokenCountSchema.optional(),
});

/**
 * A model summary now stands in for the Session history up to and including
 * `coveredThroughMessageId`. The covered events stay in the log untouched and
 * `recall` still reads them; only the history sent to the model is replaced.
 */
export const contextCompactedPayloadSchema = z
  .object({
    compactionId: nonEmptyStringSchema,
    trigger: compactionTriggerSchema,
    /** The Turn that triggered an automatic compaction; absent for manual ones. */
    turnId: nonEmptyStringSchema.optional(),
    summary: nonEmptyStringSchema,
    coveredThroughMessageId: nonEmptyStringSchema,
    coveredThroughSequence: z.number().int().positive().safe(),
    provider: nonEmptyStringSchema,
    model: nonEmptyStringSchema,
    /** Estimated conversation-history tokens before and after the replacement. */
    tokensBefore: tokenCountSchema,
    tokensAfter: tokenCountSchema,
    usage: compactionUsageSchema.optional(),
  })
  .passthrough();

/** A summary attempt that failed; recorded for diagnosis and never projected. */
export const contextCompactionFailedPayloadSchema = z
  .object({
    trigger: compactionTriggerSchema,
    turnId: nonEmptyStringSchema.optional(),
    reason: nonEmptyStringSchema,
    message: z.string().optional(),
  })
  .passthrough();

export type ContextCompactedPayload = z.infer<typeof contextCompactedPayloadSchema>;
