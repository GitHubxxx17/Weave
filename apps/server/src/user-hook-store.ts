import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { userHookSchema, type UserHook, type UserHookSource } from '@weave/plugin-builtins';
import { z } from 'zod';
import { openSharedDatabase } from './sqlite-busy-timeout.js';

/** What a caller supplies; the store assigns the id. */
export const userHookInputSchema = userHookSchema.omit({ id: true });
export type UserHookInput = z.input<typeof userHookInputSchema>;

/** Hooks beyond this count are refused, so a runaway client cannot fill the table. */
export const maxUserHooks = 100;

/**
 * The user's Hook configuration. It is current-state user configuration, so it
 * is updated in place (ADR 0005 amendment 2026-11-24), not appended.
 * The plugin reads it synchronously on every event, which keeps edits live
 * without reloading a Generation.
 */
export interface UserHookStore extends UserHookSource {
  get(id: string): UserHook | undefined;
  create(input: UserHookInput): UserHook;
  /** Replaces every field except the id. Returns `undefined` for an unknown id. */
  update(id: string, input: UserHookInput): UserHook | undefined;
  remove(id: string): boolean;
}

export class UserHookLimitError extends Error {
  constructor() {
    super(`At most ${maxUserHooks} Hooks can be configured`);
    this.name = 'UserHookLimitError';
  }
}

const createTableSql = `
  CREATE TABLE IF NOT EXISTS user_hooks (
    id TEXT PRIMARY KEY,
    position INTEGER NOT NULL,
    name TEXT NOT NULL,
    event TEXT NOT NULL,
    matcher TEXT,
    command TEXT NOT NULL,
    timeout_seconds INTEGER NOT NULL,
    on_error TEXT NOT NULL,
    enabled INTEGER NOT NULL,
    updated_at TEXT NOT NULL
  )
`;

const rowSchema = z.object({
  id: z.string(),
  name: z.string(),
  event: z.string(),
  matcher: z.string().nullable(),
  command: z.string(),
  timeout_seconds: z.number(),
  on_error: z.string(),
  enabled: z.number(),
});

function toHook(row: unknown): UserHook | undefined {
  const parsed = rowSchema.safeParse(row);
  if (!parsed.success) return undefined;
  const value = parsed.data;
  const hook = userHookSchema.safeParse({
    id: value.id,
    name: value.name,
    event: value.event,
    ...(value.matcher === null ? {} : { matcher: value.matcher }),
    command: value.command,
    timeoutSeconds: value.timeout_seconds,
    onError: value.on_error,
    enabled: value.enabled === 1,
  });
  // A row that no longer fits the schema is ignored rather than run.
  return hook.success ? hook.data : undefined;
}

/** Opens the shared SQLite file per operation, like the other small configuration stores. */
export function createSqliteUserHookStore(options: {
  readonly filename: string;
  readonly now?: () => Date;
}): UserHookStore {
  const filename = z.string().min(1).parse(options.filename);
  const now = options.now ?? (() => new Date());

  function withDatabase<T>(operation: (database: DatabaseSync) => T): T {
    const database = openSharedDatabase(filename);
    try {
      database.exec(createTableSql);
      return operation(database);
    } finally {
      database.close();
    }
  }

  const select = 'SELECT id, name, event, matcher, command, timeout_seconds, on_error, enabled';

  return {
    list() {
      return withDatabase((database) =>
        database
          .prepare(`${select} FROM user_hooks ORDER BY position ASC, id ASC`)
          .all()
          .flatMap((row) => toHook(row) ?? []),
      );
    },
    get(id) {
      return withDatabase((database) =>
        toHook(database.prepare(`${select} FROM user_hooks WHERE id = ?`).get(id)),
      );
    },
    create(input) {
      const value = userHookInputSchema.parse(input);
      const hook: UserHook = { ...value, id: randomUUID() };
      withDatabase((database) => {
        database.exec('BEGIN IMMEDIATE');
        try {
          const row = database
            .prepare('SELECT COUNT(*) AS count, COALESCE(MAX(position), 0) AS last FROM user_hooks')
            .get() as { count: number; last: number };
          if (row.count >= maxUserHooks) throw new UserHookLimitError();
          database
            .prepare(
              `INSERT INTO user_hooks
                (id, position, name, event, matcher, command, timeout_seconds, on_error, enabled, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
              hook.id,
              row.last + 1,
              hook.name,
              hook.event,
              hook.matcher ?? null,
              hook.command,
              hook.timeoutSeconds,
              hook.onError,
              hook.enabled ? 1 : 0,
              now().toISOString(),
            );
          database.exec('COMMIT');
        } catch (error: unknown) {
          database.exec('ROLLBACK');
          throw error;
        }
      });
      return hook;
    },
    update(id, input) {
      const value = userHookInputSchema.parse(input);
      const hook: UserHook = { ...value, id };
      const changed = withDatabase(
        (database) =>
          database
            .prepare(
              `UPDATE user_hooks SET name = ?, event = ?, matcher = ?, command = ?,
                 timeout_seconds = ?, on_error = ?, enabled = ?, updated_at = ?
               WHERE id = ?`,
            )
            .run(
              hook.name,
              hook.event,
              hook.matcher ?? null,
              hook.command,
              hook.timeoutSeconds,
              hook.onError,
              hook.enabled ? 1 : 0,
              now().toISOString(),
              id,
            ).changes,
      );
      return Number(changed) > 0 ? hook : undefined;
    },
    remove(id) {
      return withDatabase(
        (database) =>
          Number(database.prepare('DELETE FROM user_hooks WHERE id = ?').run(id).changes) > 0,
      );
    },
  };
}
