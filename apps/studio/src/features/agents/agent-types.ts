import { z } from 'zod';

/** The built-in Agent; it is not listed by the Server and is never stored. */
export const defaultAgentId = 'weave';
export const defaultAgentLabel = 'Weave Agent';

const agentIdSchema = z
  .string()
  .min(1)
  .max(40)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);

/** The Agent of one execution, as Studio sends it and reads it back from snapshots. */
export const agentRefSchema = z.strictObject({
  id: agentIdSchema,
  digest: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
});
export type AgentRef = z.infer<typeof agentRefSchema>;

/** One entry of `GET /agents`. */
export const agentSummarySchema = z.strictObject({
  id: agentIdSchema,
  displayName: z.string().min(1),
  description: z.string(),
  prompt: z.string(),
  tools: z.array(z.string()).optional(),
  provider: z.string().optional(),
  model: z.string().optional(),
  reasoningEffort: z.string().optional(),
  source: z.enum(['user', 'project']),
  path: z.string().optional(),
  digest: z.string().regex(/^[0-9a-f]{64}$/),
  overridesUser: z.boolean().optional(),
});
export type AgentSummary = z.infer<typeof agentSummarySchema>;

export const agentListSchema = z.strictObject({
  agents: z.array(agentSummarySchema),
  invalid: z.array(z.strictObject({ path: z.string(), message: z.string() })),
});
export type AgentList = z.infer<typeof agentListSchema>;
