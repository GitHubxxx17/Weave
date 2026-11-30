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
