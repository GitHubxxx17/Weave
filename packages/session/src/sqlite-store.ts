import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  newSessionEventSchema,
  sessionEventSchema,
  type NewSessionEvent,
  type SessionEvent,
} from './events.js';
import {
  boundCodePoints,
  executionAcceptanceCursorSchema,
  executionPreviewLimit,
  maxExecutionAcceptancePage,
  type ExecutionAcceptance,
  type ExecutionFinishedFact,
  type SessionExecutionHistoryReader,
} from './execution-history.js';
import {
  createSqliteSearchIndex,
  ensureSearchTables,
  indexSessionEvents,
} from './sqlite-search.js';
import {
  forkImportTargetError,
  prepareForkedEvents,
  readSessionEventsOptionsSchema,
  sessionIdSchema,
  SessionStoreError,
  type ForkedSessionEvent,
  type SessionEventStore,
} from './store.js';

const createTableSql = `
  CREATE TABLE IF NOT EXISTS session_events (
    session_id TEXT NOT NULL,
    sequence INTEGER NOT NULL,
    event_id TEXT NOT NULL UNIQUE,
    type TEXT NOT NULL,
    occurred_at TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    PRIMARY KEY (session_id, sequence)
  )
`;

const closedMessage = 'Session Event Store is closed';
const invalidInputMessage = 'Session Event Store input is invalid';
const ioMessage = 'Session Event Store database operation failed';
const protocolMessage = 'Session Event Store contains an invalid persisted event';
const migrationMessage = 'Session Event Store database schema is newer than this build supports';

const defaultBusyTimeoutMs = 5000;

/**
 * Ordered schema migrations. `schemaMigrations[n]` upgrades a database from
 * `user_version` n to n + 1, so the array length is the current schema version.
 * Migration 0 creates the append-only event table and is idempotent, so a
 * database created by earlier code (table present, `user_version` 0) upgrades
 * cleanly without touching existing rows.
 */
const schemaMigrations: readonly ((database: DatabaseSync) => void)[] = [
  (database) => {
    database.exec(createTableSql);
  },
  // Migration 1 only adds indexes for cross-session execution history. It does
  // not touch rows and is safe to repeat (`IF NOT EXISTS`).
  (database) => {
    database.exec(
      `CREATE INDEX IF NOT EXISTS session_events_type_time
         ON session_events (type, occurred_at, event_id)`,
    );
    database.exec(
      `CREATE INDEX IF NOT EXISTS session_events_session_type
         ON session_events (session_id, type, sequence)`,
    );
  },
  // Migration 2 adds the derived search index tables. The index is rebuilt from
  // events by `searchIndex.catchUp()`; creation never touches event rows, and a
  // build without FTS5 simply keeps the scan fallback.
  (database) => {
    ensureSearchTables(database);
  },
];

const schemaVersion = schemaMigrations.length;

/**
 * Reads the integer `user_version` that records the applied schema version.
 */
function readUserVersion(database: DatabaseSync): number {
  const row = database.prepare('PRAGMA user_version').get();
  if (row === undefined || typeof row.user_version !== 'number') {
    return 0;
  }
  return row.user_version;
}

/**
 * Applies per-connection pragmas before any migration runs. `journal_mode`
 * cannot change inside a transaction, so all three are set before `migrate`
 * opens one. `busy_timeout` and `foreign_keys` are per-connection and must be
 * set on every open; WAL is a persistent database-file setting.
 */
function configureConnection(database: DatabaseSync, busyTimeoutMs: number): void {
  database.exec(`PRAGMA busy_timeout = ${busyTimeoutMs}`);
  database.exec('PRAGMA journal_mode = WAL');
  database.exec('PRAGMA foreign_keys = ON');
}

/**
 * Brings a database up to the current schema version in a single transaction.
 * A database written by a newer build is refused rather than opened, so newer
 * on-disk structures are never read or written through older assumptions.
 */
function migrate(database: DatabaseSync): void {
  const current = readUserVersion(database);
  if (current > schemaVersion) {
    throw new SessionStoreError('session-store-migration', migrationMessage);
  }
  if (current === schemaVersion) {
    return;
  }

  database.exec('BEGIN IMMEDIATE');
  try {
    for (let version = current; version < schemaVersion; version += 1) {
      const migration = schemaMigrations[version];
      if (migration === undefined) {
        throw new SessionStoreError('session-store-migration', migrationMessage);
      }
      migration(database);
    }
    database.exec(`PRAGMA user_version = ${schemaVersion}`);
    database.exec('COMMIT');
  } catch (error) {
    try {
      database.exec('ROLLBACK');
    } catch {
      // Preserve the original migration failure.
    }
    throw error;
  }
}

/**
 * Configuration for a file-backed SQLite Session Event Store.
 */
export interface SqliteSessionEventStoreOptions {
  readonly filename: string;
  /** Milliseconds a blocked connection waits before `SQLITE_BUSY`. Defaults to 5000. */
  readonly busyTimeoutMs?: number;
  /** Use the bounded event scan for search even when FTS5 is available (tests, diagnosis). */
  readonly forceScanSearch?: boolean;
}

/**
 * Runtime validation for SQLite Store construction options.
 */
export const sqliteSessionEventStoreOptionsSchema = z.object({
  filename: z.string().min(1),
  busyTimeoutMs: z.number().int().positive().safe().optional(),
  forceScanSearch: z.boolean().optional(),
});

interface StoredEventRow {
  readonly event_id: unknown;
  readonly session_id: unknown;
  readonly sequence: unknown;
  readonly type: unknown;
  readonly occurred_at: unknown;
  readonly payload_json: unknown;
}

function requireOpen(closed: boolean): void {
  if (closed) {
    throw new SessionStoreError('session-store-closed', closedMessage);
  }
}

function asStoredEventRow(row: Record<string, unknown>): StoredEventRow {
  return {
    event_id: row.event_id,
    session_id: row.session_id,
    sequence: row.sequence,
    type: row.type,
    occurred_at: row.occurred_at,
    payload_json: row.payload_json,
  };
}

function readPersistedEvent(row: Record<string, unknown>): SessionEvent {
  const stored = asStoredEventRow(row);
  if (
    typeof stored.event_id !== 'string' ||
    typeof stored.session_id !== 'string' ||
    typeof stored.sequence !== 'number' ||
    typeof stored.type !== 'string' ||
    typeof stored.occurred_at !== 'string' ||
    typeof stored.payload_json !== 'string'
  ) {
    throw new SessionStoreError('session-store-protocol', protocolMessage);
  }

  let payload: unknown;
  try {
    payload = JSON.parse(stored.payload_json);
  } catch (error) {
    throw new SessionStoreError('session-store-protocol', protocolMessage, { cause: error });
  }

  try {
    return sessionEventSchema.parse({
      eventId: stored.event_id,
      sessionId: stored.session_id,
      sequence: stored.sequence,
      type: stored.type,
      occurredAt: stored.occurred_at,
      payload,
    });
  } catch (error) {
    throw new SessionStoreError('session-store-protocol', protocolMessage, { cause: error });
  }
}

const finishedStatuses = new Set(['completed', 'failed', 'cancelled', 'interrupted']);

/**
 * Reads execution metadata with SQL JSON functions so large accepted inputs
 * (image data) never leave SQLite. Uses the `session_events_type_time` and
 * `session_events_session_type` indexes.
 */
function createExecutionHistoryReader(
  database: DatabaseSync,
  assertOpen: () => void,
): SessionExecutionHistoryReader {
  function guard<T>(operation: () => T): T {
    assertOpen();
    try {
      return operation();
    } catch (error) {
      if (error instanceof SessionStoreError) throw error;
      throw new SessionStoreError('session-store-io', ioMessage, { cause: error });
    }
  }

  return {
    async listExecutionAcceptances(queryInput) {
      const limit = Math.min(Math.max(1, Math.trunc(queryInput.limit)), maxExecutionAcceptancePage);
      const before =
        queryInput.before === undefined
          ? undefined
          : executionAcceptanceCursorSchema.safeParse(queryInput.before);
      if (before !== undefined && !before.success) {
        throw new SessionStoreError('session-store-invalid-input', invalidInputMessage);
      }
      if (queryInput.since !== undefined && !z.iso.datetime().safeParse(queryInput.since).success) {
        throw new SessionStoreError('session-store-invalid-input', invalidInputMessage);
      }
      const conditions = ["type = 'execution.accepted'"];
      const parameters: (string | number)[] = [];
      if (before?.success === true) {
        conditions.push('(occurred_at < ? OR (occurred_at = ? AND event_id < ?))');
        parameters.push(before.data.occurredAt, before.data.occurredAt, before.data.eventId);
      }
      if (queryInput.since !== undefined) {
        conditions.push('occurred_at >= ?');
        parameters.push(queryInput.since);
      }
      parameters.push(limit);
      return guard(() =>
        database
          .prepare(
            `SELECT session_id, sequence, event_id, occurred_at,
                json_extract(payload_json, '$.executionId') AS execution_id,
                json_extract(payload_json, '$.turnId') AS turn_id,
                json_extract(payload_json, '$.userMessageId') AS user_message_id,
                json_extract(payload_json, '$.dispatch') AS dispatch,
                json_extract(payload_json, '$.forkCopy') AS fork_copy,
                json_extract(payload_json, '$.input.provider') AS provider,
                json_extract(payload_json, '$.input.model') AS model,
                (SELECT substr(group_concat(json_extract(part.value, '$.text'), char(10)), 1, ${executionPreviewLimit})
                   FROM json_each(payload_json, '$.input.userMessage.content') AS part
                  WHERE json_extract(part.value, '$.type') = 'text') AS preview
             FROM session_events
             WHERE ${conditions.join(' AND ')}
             ORDER BY occurred_at DESC, event_id DESC
             LIMIT ?`,
          )
          .all(...parameters)
          .map((row): ExecutionAcceptance => {
            if (
              typeof row.session_id !== 'string' ||
              typeof row.sequence !== 'number' ||
              typeof row.event_id !== 'string' ||
              typeof row.occurred_at !== 'string' ||
              typeof row.execution_id !== 'string' ||
              typeof row.turn_id !== 'string' ||
              typeof row.user_message_id !== 'string' ||
              typeof row.provider !== 'string' ||
              typeof row.model !== 'string'
            ) {
              throw new SessionStoreError('session-store-protocol', protocolMessage);
            }
            return {
              sessionId: row.session_id,
              sequence: row.sequence,
              eventId: row.event_id,
              occurredAt: row.occurred_at,
              executionId: row.execution_id,
              turnId: row.turn_id,
              userMessageId: row.user_message_id,
              ...(row.dispatch === 'queued' ? { dispatch: 'queued' as const } : {}),
              ...(row.fork_copy === 1 ? { forkCopy: true as const } : {}),
              provider: row.provider,
              model: row.model,
              preview:
                typeof row.preview === 'string'
                  ? boundCodePoints(row.preview, executionPreviewLimit)
                  : '',
            };
          }),
      );
    },

    async readExecutionLifecycle(sessionIdInput, afterSequence = 0) {
      if (!sessionIdSchema.safeParse(sessionIdInput).success) {
        throw new SessionStoreError('session-store-invalid-input', invalidInputMessage);
      }
      return guard(() => {
        const rows = database
          .prepare(
            `SELECT type, sequence, occurred_at,
                json_extract(payload_json, '$.executionId') AS execution_id,
                json_extract(payload_json, '$.status') AS status,
                json_extract(payload_json, '$.reason') AS reason
             FROM session_events
             WHERE session_id = ? AND type IN ('execution.claimed', 'execution.finished')
               AND sequence > ?
             ORDER BY sequence ASC`,
          )
          .all(sessionIdInput, afterSequence);
        const claimed: string[] = [];
        const finished: ExecutionFinishedFact[] = [];
        for (const row of rows) {
          if (typeof row.execution_id !== 'string') {
            throw new SessionStoreError('session-store-protocol', protocolMessage);
          }
          if (row.type === 'execution.claimed') {
            claimed.push(row.execution_id);
            continue;
          }
          if (
            typeof row.status !== 'string' ||
            !finishedStatuses.has(row.status) ||
            typeof row.sequence !== 'number' ||
            typeof row.occurred_at !== 'string'
          ) {
            throw new SessionStoreError('session-store-protocol', protocolMessage);
          }
          finished.push({
            executionId: row.execution_id,
            status: row.status as ExecutionFinishedFact['status'],
            ...(typeof row.reason === 'string' ? { reason: row.reason } : {}),
            sequence: row.sequence,
            occurredAt: row.occurred_at,
          });
        }
        return { claimed, finished };
      });
    },
  };
}

/**
 * Creates a file-backed append-only Session Event Store using Node's built-in SQLite API.
 */
export function createSqliteSessionEventStore(
  options: SqliteSessionEventStoreOptions,
): SessionEventStore {
  const optionsResult = sqliteSessionEventStoreOptionsSchema.safeParse(options);
  if (!optionsResult.success) {
    throw new SessionStoreError('session-store-invalid-input', invalidInputMessage);
  }

  let database: DatabaseSync;
  let searchable = false;
  try {
    database = new DatabaseSync(optionsResult.data.filename);
  } catch (error) {
    throw new SessionStoreError('session-store-io', ioMessage, { cause: error });
  }

  try {
    configureConnection(database, optionsResult.data.busyTimeoutMs ?? defaultBusyTimeoutMs);
    migrate(database);
    searchable = ensureSearchTables(database) && optionsResult.data.forceScanSearch !== true;
  } catch (error) {
    try {
      database.close();
    } catch {
      // Preserve the original configuration or migration failure.
    }
    if (error instanceof SessionStoreError) {
      throw error;
    }
    throw new SessionStoreError('session-store-io', ioMessage, { cause: error });
  }

  let closed = false;

  return {
    executionHistory: createExecutionHistoryReader(database, () => requireOpen(closed)),
    searchIndex: createSqliteSearchIndex(database, {
      fts: searchable,
      assertOpen: () => requireOpen(closed),
    }),

    async append(
      sessionIdInput: string,
      eventsInput: readonly NewSessionEvent[],
    ): Promise<readonly SessionEvent[]> {
      requireOpen(closed);

      const sessionIdResult = sessionIdSchema.safeParse(sessionIdInput);
      const eventsResult = Array.isArray(eventsInput)
        ? eventsInput.map((event) => newSessionEventSchema.safeParse(event))
        : [];

      if (
        !sessionIdResult.success ||
        !Array.isArray(eventsInput) ||
        eventsResult.some((result) => !result.success)
      ) {
        throw new SessionStoreError('session-store-invalid-input', invalidInputMessage);
      }

      if (eventsInput.length === 0) {
        return [];
      }

      const nextEvents: SessionEvent[] = [];
      let transactionStarted = false;

      try {
        database.exec('BEGIN IMMEDIATE');
        transactionStarted = true;

        const sequenceRow = database
          .prepare(
            'SELECT COALESCE(MAX(sequence), 0) AS max_sequence FROM session_events WHERE session_id = ?',
          )
          .get(sessionIdInput);
        const currentSequence =
          sequenceRow === undefined || typeof sequenceRow.max_sequence !== 'number'
            ? 0
            : sequenceRow.max_sequence;

        for (const [index, event] of eventsInput.entries()) {
          const persistedEvent = sessionEventSchema.parse({
            type: event.type,
            payload: event.payload,
            eventId: randomUUID(),
            sessionId: sessionIdInput,
            sequence: currentSequence + index + 1,
            occurredAt: new Date().toISOString(),
          });
          nextEvents.push(persistedEvent);

          database
            .prepare(
              `INSERT INTO session_events
                (session_id, sequence, event_id, type, occurred_at, payload_json)
               VALUES (?, ?, ?, ?, ?, ?)`,
            )
            .run(
              persistedEvent.sessionId,
              persistedEvent.sequence,
              persistedEvent.eventId,
              persistedEvent.type,
              persistedEvent.occurredAt,
              JSON.stringify(persistedEvent.payload),
            );
        }

        if (searchable) indexSessionEvents(database, sessionIdInput, nextEvents);

        database.exec('COMMIT');
        transactionStarted = false;
        return nextEvents;
      } catch (error) {
        if (transactionStarted) {
          try {
            database.exec('ROLLBACK');
          } catch {
            // Preserve the original database or validation failure.
          }
        }

        if (error instanceof SessionStoreError) {
          throw error;
        }
        throw new SessionStoreError('session-store-io', ioMessage, { cause: error });
      }
    },

    async importForkedEvents(
      sessionIdInput: string,
      eventsInput: readonly ForkedSessionEvent[],
    ): Promise<readonly SessionEvent[]> {
      requireOpen(closed);
      if (!sessionIdSchema.safeParse(sessionIdInput).success) {
        throw new SessionStoreError('session-store-invalid-input', invalidInputMessage);
      }
      const prepared = prepareForkedEvents(eventsInput, new Date());
      const imported: SessionEvent[] = [];
      let transactionStarted = false;
      try {
        database.exec('BEGIN IMMEDIATE');
        transactionStarted = true;
        const existing = database
          .prepare('SELECT COUNT(*) AS total FROM session_events WHERE session_id = ?')
          .get(sessionIdInput);
        if (existing === undefined || existing.total !== 0) throw forkImportTargetError();

        for (const [index, { event, occurredAt }] of prepared.entries()) {
          const persistedEvent = sessionEventSchema.parse({
            type: event.type,
            payload: event.payload,
            eventId: randomUUID(),
            sessionId: sessionIdInput,
            sequence: index + 1,
            occurredAt,
          });
          imported.push(persistedEvent);
          database
            .prepare(
              `INSERT INTO session_events
                (session_id, sequence, event_id, type, occurred_at, payload_json)
               VALUES (?, ?, ?, ?, ?, ?)`,
            )
            .run(
              persistedEvent.sessionId,
              persistedEvent.sequence,
              persistedEvent.eventId,
              persistedEvent.type,
              persistedEvent.occurredAt,
              JSON.stringify(persistedEvent.payload),
            );
        }
        if (searchable) indexSessionEvents(database, sessionIdInput, imported);

        database.exec('COMMIT');
        transactionStarted = false;
        return imported;
      } catch (error) {
        if (transactionStarted) {
          try {
            database.exec('ROLLBACK');
          } catch {
            // Preserve the original database or validation failure.
          }
        }
        if (error instanceof SessionStoreError) throw error;
        throw new SessionStoreError('session-store-io', ioMessage, { cause: error });
      }
    },

    async read(
      sessionIdInput: string,
      optionsInput?: { readonly afterSequence?: number },
    ): Promise<readonly SessionEvent[]> {
      requireOpen(closed);

      const sessionIdResult = sessionIdSchema.safeParse(sessionIdInput);
      const optionsResult = readSessionEventsOptionsSchema.safeParse(optionsInput ?? {});
      if (!sessionIdResult.success || !optionsResult.success) {
        throw new SessionStoreError('session-store-invalid-input', invalidInputMessage);
      }

      try {
        const rows = database
          .prepare(
            `SELECT
              event_id,
              session_id,
              sequence,
              type,
              occurred_at,
              payload_json
             FROM session_events
             WHERE session_id = ? AND sequence > ?
             ORDER BY sequence ASC`,
          )
          .all(sessionIdInput, optionsResult.data.afterSequence ?? 0);

        return rows.map((row) => readPersistedEvent(row));
      } catch (error) {
        if (error instanceof SessionStoreError) {
          throw error;
        }
        throw new SessionStoreError('session-store-io', ioMessage, { cause: error });
      }
    },

    async close(): Promise<void> {
      if (closed) {
        return;
      }

      closed = true;
      try {
        database.close();
      } catch (error) {
        throw new SessionStoreError('session-store-io', ioMessage, { cause: error });
      }
    },
  };
}
