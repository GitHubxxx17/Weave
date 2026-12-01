import { fileAttachmentSummariesSchema } from '../file-context/file-context-types.js';
import { z } from 'zod';
import { agentRefSchema } from '../agents/agent-types.js';
import { turnSkillsSchema } from '../skills/skill-types.js';

const nonEmptyStringSchema = z.string().min(1);

/** Why a `tool-not-permitted` call was refused (mirrors the Server's tool-result event). */
export const toolDenialReasonSchema = z.enum(['agent-allowlist', 'task-scope', 'run-authority']);
export type ToolDenialReason = z.infer<typeof toolDenialReasonSchema>;
const messageMetadataSchema = z.object({
  messageId: nonEmptyStringSchema.optional(),
  sequence: z.number().int().positive().optional(),
  occurredAt: z.string().datetime().optional(),
  turnId: nonEmptyStringSchema.optional(),
});

const contentPartSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string() }),
  z.object({ type: z.literal('reasoning'), text: z.string() }),
  z.object({ type: z.literal('image'), mediaType: z.string(), data: z.string() }),
]);

const messageSchema = z.discriminatedUnion('role', [
  z
    .object({ role: z.literal('system'), content: z.array(contentPartSchema) })
    .extend(messageMetadataSchema.shape),
  z
    .object({
      role: z.literal('user'),
      content: z.array(contentPartSchema),
      fileAttachments: fileAttachmentSummariesSchema.optional(),
      /** `insert`: joined an already running Turn at a step boundary. */
      delivery: z.literal('insert').optional(),
    })
    .extend(messageMetadataSchema.shape),
  z
    .object({
      role: z.literal('assistant'),
      content: z.array(contentPartSchema),
      toolCalls: z
        .array(
          z.object({
            id: nonEmptyStringSchema,
            name: nonEmptyStringSchema,
            arguments: z.string(),
          }),
        )
        .optional(),
    })
    .extend(messageMetadataSchema.shape),
  z
    .object({
      role: z.literal('tool'),
      toolCallId: nonEmptyStringSchema,
      content: z.array(contentPartSchema),
    })
    .extend(messageMetadataSchema.shape),
]);

const sessionSummarySchema = z.object({
  id: nonEmptyStringSchema,
  title: nonEmptyStringSchema,
  archivedAt: z.string().datetime().optional(),
  deletedAt: z.string().datetime().optional(),
  lastSequence: z.number().int().nonnegative(),
  lastMessage: messageSchema.optional(),
  /** Present on a Session dispatched by an Agent task; root Sessions omit it. */
  taskOrigin: z
    .strictObject({
      taskId: z.uuid(),
      rootSessionId: nonEmptyStringSchema,
      parentSessionId: nonEmptyStringSchema,
    })
    .refine((origin) => origin.rootSessionId === origin.parentSessionId)
    .optional(),
});

const projectSchemaBase = z.object({
  id: nonEmptyStringSchema,
  name: nonEmptyStringSchema,
  folderName: nonEmptyStringSchema,
  folderPath: z.string().min(1).optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

const projectListWarningSchema = z.object({
  code: z.literal('session-projection-invalid'),
  sessionId: nonEmptyStringSchema,
});

/** A Project summary returned by the Server workspace API. */
export const projectSchema = projectSchemaBase;

export const projectWithSessionsSchema = projectSchema.extend({
  sessions: z.array(sessionSummarySchema),
});

/** The response returned by `GET /projects`. */
export const projectListResponseSchema = z.object({
  projects: z.array(projectWithSessionsSchema),
  warnings: z.array(projectListWarningSchema),
});

/** Token usage as reported by the Server; absent counters were not reported. */
const tokenCountSchema = z.number().int().nonnegative();
export const turnUsageSchema = z.object({
  inputTokens: tokenCountSchema.optional(),
  outputTokens: tokenCountSchema.optional(),
  totalTokens: tokenCountSchema.optional(),
  cacheReadTokens: tokenCountSchema.optional(),
  cacheWriteTokens: tokenCountSchema.optional(),
  reasoningTokens: tokenCountSchema.optional(),
});

/** Estimated send-window composition of one model step, by source category. */
export const contextCategoriesSchema = z.object({
  system: tokenCountSchema,
  tools: tokenCountSchema,
  userMessages: tokenCountSchema,
  assistantText: tokenCountSchema,
  assistantReasoning: tokenCountSchema,
  toolCalls: tokenCountSchema,
  toolResults: tokenCountSchema,
  skeleton: tokenCountSchema,
});

/** The deterministic context breakdown recorded for a model request. */
export const contextBreakdownSchema = z.object({
  windowTokens: tokenCountSchema,
  sentTokens: tokenCountSchema,
  ratio: z.number().min(0).max(1),
  trimmed: z.boolean(),
  categories: contextCategoriesSchema,
});

/** One task in the Agent plan checklist. */
export const planItemSchema = z.object({
  step: nonEmptyStringSchema,
  status: z.enum(['pending', 'in_progress', 'completed']),
});

/** The task plan the Agent maintains with the update_plan tool. */
export const planSchema = z.object({
  explanation: z.string().optional(),
  items: z.array(planItemSchema),
});

export const turnRequestMetadataSchema = z.strictObject({
  provider: nonEmptyStringSchema,
  model: nonEmptyStringSchema,
  temperature: z.number().finite().nonnegative().optional(),
  maxTokens: z.number().finite().nonnegative().optional(),
  useProviderDefaults: z.boolean().optional(),
  reasoningEffort: nonEmptyStringSchema.optional(),
  permissionMode: z.enum(['ask', 'trust', 'yolo']),
  agent: agentRefSchema.optional(),
  delegation: z.enum(['auto', 'off']).optional(),
});
/** Per-Turn timing, attribution, and token usage summed over its model steps. */
export const turnSummarySchema = z.object({
  turnId: nonEmptyStringSchema,
  userMessageId: nonEmptyStringSchema.optional(),
  request: turnRequestMetadataSchema.optional(),
  skills: turnSkillsSchema.optional(),
  status: z.enum(['running', 'completed', 'failed', 'cancelled']),
  startedAt: z.string().datetime(),
  completedAt: z.string().datetime().optional(),
  provider: nonEmptyStringSchema.optional(),
  model: nonEmptyStringSchema.optional(),
  usage: turnUsageSchema.optional(),
  context: contextBreakdownSchema.optional(),
  plan: planSchema.optional(),
  modelSteps: z
    .array(
      z.object({
        startedAt: z.string().datetime(),
        completedAt: z.string().datetime().optional(),
        usage: turnUsageSchema.optional(),
        context: contextBreakdownSchema.optional(),
      }),
    )
    .default([]),
  toolResults: z
    .array(
      z.object({
        toolCallId: nonEmptyStringSchema,
        status: z.enum(['completed', 'failed']),
        errorCode: nonEmptyStringSchema.optional(),
        errorReason: toolDenialReasonSchema.optional(),
        errorAgentId: nonEmptyStringSchema.optional(),
        errorAgentName: nonEmptyStringSchema.optional(),
      }),
    )
    .default([]),
  toolCalls: z.number().int().nonnegative().default(0),
  failedToolCalls: z.number().int().nonnegative().default(0),
});

/**
 * One model summary that stands in for earlier history. The covered messages
 * stay in the Session; the divider appears before the first message after
 * `coveredThroughSequence`.
 */
export const sessionCompactionSchema = z.object({
  compactionId: nonEmptyStringSchema,
  sequence: z.number().int().positive(),
  occurredAt: z.string().datetime(),
  trigger: z.enum(['auto', 'overflow', 'manual']),
  turnId: nonEmptyStringSchema.optional(),
  summary: z.string(),
  coveredThroughMessageId: nonEmptyStringSchema,
  coveredThroughSequence: z.number().int().positive(),
  provider: nonEmptyStringSchema,
  model: nonEmptyStringSchema,
  tokensBefore: tokenCountSchema,
  tokensAfter: tokenCountSchema,
  usage: turnUsageSchema.optional(),
});

/** A complete Session returned by `GET /sessions/:sessionId`. */
export const sessionDetailSchema = sessionSummarySchema.extend({
  messages: z.array(messageSchema),
  turns: z.array(turnSummarySchema).default([]),
  compactions: z.array(sessionCompactionSchema).default([]),
  /** Custom Agent selected for this Session; absent means the default Weave Agent. */
  agentId: nonEmptyStringSchema.optional(),
  /** Set on a Session created by editing a message of another Session. */
  forkedFrom: z
    .strictObject({ sessionId: nonEmptyStringSchema, turnId: nonEmptyStringSchema })
    .optional(),
});

export type TurnUsage = z.infer<typeof turnUsageSchema>;
export type TurnSummary = z.infer<typeof turnSummarySchema>;
export type SessionCompaction = z.infer<typeof sessionCompactionSchema>;
export type ContextCategories = z.infer<typeof contextCategoriesSchema>;
export type ContextBreakdown = z.infer<typeof contextBreakdownSchema>;
export type PlanItem = z.infer<typeof planItemSchema>;
export type AgentPlan = z.infer<typeof planSchema>;

export type ContentPart = z.infer<typeof contentPartSchema>;
export type WorkspaceMessage = z.infer<typeof messageSchema>;
export type SessionSummary = z.infer<typeof sessionSummarySchema>;
export type Project = z.infer<typeof projectSchema>;
export type ProjectWithSessions = z.infer<typeof projectWithSessionsSchema>;
export type ProjectListWarning = z.infer<typeof projectListWarningSchema>;
export type ProjectListResponse = z.infer<typeof projectListResponseSchema>;
export type SessionDetail = z.infer<typeof sessionDetailSchema>;

export interface CreateProjectInput {
  readonly name: string;
  readonly folderName: string;
  readonly folderPath?: string;
}

export interface WorkspaceApiErrorPayload {
  readonly error: {
    readonly code: string;
    readonly message: string;
  };
}
