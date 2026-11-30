import { z } from 'zod';

/** The built-in Agent. It is never stored and cannot be redefined. */
export const defaultAgentId = 'weave';

/** Lower-case words joined by single hyphens; doubles as the `.weave/agents/<id>.md` file name. */
export const agentIdSchema = z
  .string()
  .min(1)
  .max(40)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  .refine((id) => id !== defaultAgentId, `"${defaultAgentId}" is reserved for the default Agent`);

/** A tool name, or a prefix ending in `*` such as `mcp_*`. */
export const agentToolPatternSchema = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[A-Za-z0-9_.:-]+\*?$/);

export const maxAgentPromptLength = 16_384;

/** What the user or a project file defines. It can only narrow tools and append prompt text. */
export const agentDefinitionSchema = z
  .strictObject({
    id: agentIdSchema,
    displayName: z.string().trim().min(1).max(60),
    description: z.string().trim().max(300).default(''),
    /** Appended after the default system prompt; never replaces it. */
    prompt: z.string().max(maxAgentPromptLength).default(''),
    /** Absent means every tool; an empty list means no tool. */
    tools: z.array(agentToolPatternSchema).max(200).optional(),
    provider: z.string().min(1).max(240).optional(),
    model: z.string().min(1).max(240).optional(),
    reasoningEffort: z.string().min(1).max(240).optional(),
  })
  .refine((value) => value.model === undefined || value.provider !== undefined, {
    message: 'model requires provider',
    path: ['model'],
  });
export type AgentDefinition = z.infer<typeof agentDefinitionSchema>;
export type AgentDefinitionInput = z.input<typeof agentDefinitionSchema>;

/** Which agents a Session or child run used: the id plus the digest of the definition applied. */
export const agentRefSchema = z.strictObject({
  id: agentIdSchema,
  /** Filled by the Server when it accepts an execution; clients may omit it. */
  digest: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
});
export type AgentRef = z.infer<typeof agentRefSchema>;

export const agentSourceSchema = z.enum(['user', 'project']);
export type AgentSource = z.infer<typeof agentSourceSchema>;

/** One entry of `GET /agents`. */
export const agentSummarySchema = z.strictObject({
  id: z.string().min(1),
  displayName: z.string().min(1),
  description: z.string(),
  prompt: z.string(),
  tools: z.array(z.string()).optional(),
  provider: z.string().optional(),
  model: z.string().optional(),
  reasoningEffort: z.string().optional(),
  source: agentSourceSchema,
  /** Project-relative file path of a project-level definition. */
  path: z.string().optional(),
  digest: z.string().regex(/^[0-9a-f]{64}$/),
  /** A project definition that replaces a user definition of the same id. */
  overridesUser: z.boolean().optional(),
});
export type AgentSummary = z.infer<typeof agentSummarySchema>;

export const agentListSchema = z.strictObject({
  agents: z.array(agentSummarySchema),
  /** Project files that could not be used, with the reason. */
  invalid: z.array(z.strictObject({ path: z.string(), message: z.string() })),
});
export type AgentList = z.infer<typeof agentListSchema>;

/** True when `name` is permitted by a whitelist; an absent whitelist permits everything. */
export function agentAllowsTool(tools: readonly string[] | undefined, name: string): boolean {
  if (tools === undefined) return true;
  return tools.some((pattern) =>
    pattern.endsWith('*') ? name.startsWith(pattern.slice(0, -1)) : pattern === name,
  );
}
