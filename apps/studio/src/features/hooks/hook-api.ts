import { z } from 'zod';

import { runtimeApiUrl } from '../runtime/runtime-bridge.js';

/** A stable failure raised by the browser-side Hook settings client. */
export class HookApiError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status: number, options?: ErrorOptions) {
    super(message, options);
    this.name = 'HookApiError';
    this.code = code;
    this.status = status;
  }
}

export const hookEvents = [
  'agentSpawn',
  'userPromptSubmit',
  'preToolUse',
  'postToolUse',
  'stop',
] as const;
export type HookEvent = (typeof hookEvents)[number];

export const hookTimeoutRange = { min: 1, max: 60, default: 10 } as const;

const hookSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  event: z.enum(hookEvents),
  matcher: z.string().min(1).optional(),
  command: z.string().min(1),
  timeoutSeconds: z.number().int(),
  onError: z.enum(['allow', 'block']),
  enabled: z.boolean(),
});
export type UserHook = z.infer<typeof hookSchema>;

/** What the form edits and the Server stores; the id is assigned by the Server. */
export type UserHookDraft = Omit<UserHook, 'id'>;

const hookListSchema = z.object({ hooks: z.array(hookSchema) });

const trialSchema = z.object({
  input: z.record(z.string(), z.unknown()),
  exitCode: z.number().int().nullable(),
  timedOut: z.boolean(),
  durationMs: z.number().int().nonnegative(),
  stdout: z.string(),
  stderr: z.string(),
  truncated: z.boolean(),
  spawnError: z.string().optional(),
  outcome: z.enum(['ok', 'blocked', 'warned']),
  reason: z.string(),
});
export type HookTrialResult = z.infer<typeof trialSchema>;

const errorPayloadSchema = z.object({
  error: z.object({ code: z.string().min(1), message: z.string().min(1) }),
});

async function request<T>(
  path: string,
  schema: z.ZodType<T>,
  init?: { method: string; body?: unknown; signal?: AbortSignal | undefined },
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(runtimeApiUrl(path), {
      method: init?.method ?? 'GET',
      ...(init?.body === undefined
        ? {}
        : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(init.body) }),
      ...(init?.signal === undefined ? {} : { signal: init.signal }),
    });
  } catch (error: unknown) {
    if (init?.signal?.aborted === true) throw error;
    throw new HookApiError('hook-api-network', '无法连接到本地服务', 0, { cause: error });
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch (error: unknown) {
    throw new HookApiError('hook-api-protocol', '本地服务返回了无效响应', response.status, {
      cause: error,
    });
  }
  if (!response.ok) {
    const parsed = errorPayloadSchema.safeParse(payload);
    if (parsed.success)
      throw new HookApiError(parsed.data.error.code, parsed.data.error.message, response.status);
    throw new HookApiError('hook-api-protocol', '本地服务错误响应格式无效', response.status);
  }
  const parsed = schema.safeParse(payload);
  if (!parsed.success)
    throw new HookApiError('hook-api-protocol', '本地服务返回的数据格式无效', response.status, {
      cause: parsed.error,
    });
  return parsed.data;
}

export async function listHooks(signal?: AbortSignal): Promise<readonly UserHook[]> {
  return (await request('/settings/hooks', hookListSchema, { method: 'GET', signal })).hooks;
}

export function createHook(draft: UserHookDraft): Promise<UserHook> {
  return request('/settings/hooks', hookSchema, { method: 'POST', body: draft });
}

export function updateHook(id: string, draft: UserHookDraft): Promise<UserHook> {
  return request(`/settings/hooks/${encodeURIComponent(id)}`, hookSchema, {
    method: 'PUT',
    body: draft,
  });
}

export async function deleteHook(id: string): Promise<void> {
  await request(
    `/settings/hooks/${encodeURIComponent(id)}`,
    z.object({ deleted: z.literal(true) }),
    {
      method: 'DELETE',
    },
  );
}

export function trialRunHook(id: string): Promise<HookTrialResult> {
  return request(`/settings/hooks/${encodeURIComponent(id)}/test`, trialSchema, {
    method: 'POST',
    body: {},
  });
}
