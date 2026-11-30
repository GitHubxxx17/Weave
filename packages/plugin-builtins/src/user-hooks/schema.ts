import { z } from 'zod';

/** The five conversation events a user Hook can attach to (names follow Kiro). */
export const userHookEvents = [
  'agentSpawn',
  'userPromptSubmit',
  'preToolUse',
  'postToolUse',
  'stop',
] as const;
export type UserHookEvent = (typeof userHookEvents)[number];

export const userHookEventSchema = z.enum(userHookEvents);

export const minUserHookTimeoutSeconds = 1;
export const maxUserHookTimeoutSeconds = 60;
export const defaultUserHookTimeoutSeconds = 10;

/** One Hook as the user configured it. */
export const userHookSchema = z
  .object({
    id: z.string().min(1).max(128),
    name: z.string().trim().min(1).max(80),
    event: userHookEventSchema,
    /** Tool-name pattern for `preToolUse` and `postToolUse`; `*` matches any run of characters. */
    matcher: z.string().trim().min(1).max(200).optional(),
    /** Run with `/bin/sh -c` (`cmd /c` on Windows). */
    command: z.string().trim().min(1).max(4096),
    timeoutSeconds: z
      .number()
      .int()
      .min(minUserHookTimeoutSeconds)
      .max(maxUserHookTimeoutSeconds)
      .default(defaultUserHookTimeoutSeconds),
    /** What an unexpected exit code, a timeout or a spawn failure does. */
    onError: z.enum(['allow', 'block']).default('allow'),
    enabled: z.boolean().default(true),
  })
  .strict();
export type UserHook = z.infer<typeof userHookSchema>;

/** Where the plugin reads the current Hook configuration; read again on every event. */
export interface UserHookSource {
  list(): readonly UserHook[];
}

/** Version of the JSON a Hook receives on stdin. */
export const userHookInputVersion = 1;

/**
 * The JSON written to a Hook's stdin. Fields other than the first four depend
 * on the event; see the design document for the table.
 */
export interface UserHookInput {
  readonly schemaVersion: typeof userHookInputVersion;
  readonly event: UserHookEvent;
  readonly sessionId: string;
  readonly projectDir: string;
  readonly turnId?: string | undefined;
  /** `userPromptSubmit`: the text of the user message. */
  readonly prompt?: string | undefined;
  readonly toolName?: string | undefined;
  readonly toolCallId?: string | undefined;
  /** Tool arguments, parsed from JSON when valid, otherwise the raw text. */
  readonly toolArguments?: unknown;
  /** `postToolUse`: the result as the model sees it. */
  readonly toolResult?: { readonly content: string; readonly truncated: boolean } | undefined;
  /** `stop`: how the turn ended. */
  readonly status?: 'completed' | 'failed' | 'cancelled' | undefined;
  readonly reason?: string | undefined;
}

/** Session event recording one Hook run (`builtin-user-hooks/hook-run`). */
export const hookRunPayloadSchema = z
  .object({
    hookId: z.string().min(1).max(128),
    hookName: z.string().min(1).max(80),
    event: userHookEventSchema,
    exitCode: z.number().int().nullable(),
    timedOut: z.boolean(),
    durationMs: z.number().int().min(0),
    blocked: z.boolean(),
    /** `ok`: exit 0; `blocked`: stopped the action; `warned`: failed but allowed. */
    outcome: z.enum(['ok', 'blocked', 'warned']),
    /** First 1 KB of stderr. */
    stderr: z.string().max(1100),
    contextBytes: z.number().int().min(0).optional(),
    turnId: z.string().min(1).optional(),
    toolCallId: z.string().min(1).optional(),
    toolName: z.string().min(1).optional(),
  })
  .strict();
export type HookRunPayload = z.infer<typeof hookRunPayloadSchema>;

/** Whether `toolName` matches a Hook's `matcher`; no matcher matches every tool. */
export function matchesTool(matcher: string | undefined, toolName: string): boolean {
  if (matcher === undefined) return true;
  const pattern = matcher
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  return new RegExp(`^${pattern}$`).test(toolName);
}
