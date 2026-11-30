import { z } from 'zod';
import { runtimeApiUrl } from '../runtime/runtime-bridge.js';
import { agentListSchema, type AgentList } from './agent-types.js';

export class AgentApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'AgentApiError';
  }
}

const errorSchema = z.object({ error: z.object({ code: z.string(), message: z.string() }) });

async function send<T>(
  path: string,
  init: RequestInit,
  schema: z.ZodType<T> | undefined,
): Promise<T | undefined> {
  const response = await fetch(runtimeApiUrl(path), init);
  if (response.status === 204) return undefined;
  const data: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const parsed = errorSchema.safeParse(data);
    throw new AgentApiError(
      parsed.success ? parsed.data.error.code : 'agent-api-protocol',
      parsed.success ? parsed.data.error.message : 'Agent 服务返回无效响应',
      response.status,
    );
  }
  if (schema === undefined) return undefined;
  const parsed = schema.safeParse(data);
  if (!parsed.success) throw new AgentApiError('agent-api-protocol', 'Agent 服务返回无效数据', 0);
  return parsed.data;
}

/** User-level definitions merged with the project's `.weave/agents`, as the Server resolves them. */
export async function fetchAgents(
  projectId: string | undefined,
  signal?: AbortSignal,
): Promise<AgentList> {
  const query =
    projectId === undefined || projectId === ''
      ? ''
      : `?projectId=${encodeURIComponent(projectId)}`;
  return (await send(`/agents${query}`, signal === undefined ? {} : { signal }, agentListSchema))!;
}

/** Records the Agent of a Session's next executions; `weave` returns to the default Agent. */
export async function selectSessionAgent(sessionId: string, agentId: string): Promise<void> {
  await send(
    `/sessions/${encodeURIComponent(sessionId)}/agent`,
    {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ agentId }),
    },
    undefined,
  );
}

const agentToolsSchema = z.strictObject({
  tools: z.array(
    z.strictObject({ name: z.string().min(1), description: z.string(), readOnly: z.boolean() }),
  ),
});
export type AgentTool = z.infer<typeof agentToolsSchema>['tools'][number];

/** Tools of the Server's current Generation, offered as whitelist choices. */
export async function fetchAgentTools(signal?: AbortSignal): Promise<readonly AgentTool[]> {
  return (await send('/agents/tools', signal === undefined ? {} : { signal }, agentToolsSchema))!
    .tools;
}

/** The fields Settings edits; empty optional fields are omitted. */
export interface AgentDraft {
  readonly id: string;
  readonly displayName: string;
  readonly description: string;
  readonly prompt: string;
  /** Undefined means every tool. */
  readonly tools?: readonly string[] | undefined;
  readonly provider?: string | undefined;
  readonly model?: string | undefined;
  readonly reasoningEffort?: string | undefined;
}

function definitionBody(draft: AgentDraft): string {
  return JSON.stringify({
    id: draft.id,
    displayName: draft.displayName,
    description: draft.description,
    prompt: draft.prompt,
    ...(draft.tools === undefined ? {} : { tools: draft.tools }),
    ...(draft.provider === undefined ? {} : { provider: draft.provider }),
    ...(draft.model === undefined ? {} : { model: draft.model }),
    ...(draft.reasoningEffort === undefined ? {} : { reasoningEffort: draft.reasoningEffort }),
  });
}

const json = { 'content-type': 'application/json' };

export async function createAgent(draft: AgentDraft): Promise<void> {
  await send(
    '/settings/agents',
    { method: 'POST', headers: json, body: definitionBody(draft) },
    undefined,
  );
}

/** Replaces a user-level definition; fields left out are cleared. */
export async function updateAgent(draft: AgentDraft): Promise<void> {
  await send(
    `/settings/agents/${encodeURIComponent(draft.id)}`,
    { method: 'PUT', headers: json, body: definitionBody(draft) },
    undefined,
  );
}

export async function deleteAgent(agentId: string): Promise<void> {
  await send(`/settings/agents/${encodeURIComponent(agentId)}`, { method: 'DELETE' }, undefined);
}
