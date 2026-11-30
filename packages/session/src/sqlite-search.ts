import type { DatabaseSync } from 'node:sqlite';
import {
  codePointLength,
  containsText,
  escapeLike,
  ftsPhrase,
  maxSearchDocuments,
  scanMessageWindow,
  scanTitleWindow,
  searchOperationFor,
  shortQueryWindow,
  type SearchDocument,
  type SearchOperation,
  type SessionSearchIndex,
  type SessionSearchQuery,
} from './search-index.js';

/** Creates the derived index tables. Returns whether FTS5 with `trigram` is usable. */
export function ensureSearchTables(database: DatabaseSync): boolean {
  database.exec(
    `CREATE TABLE IF NOT EXISTS session_search_state (
       session_id TEXT PRIMARY KEY,
       indexed_sequence INTEGER NOT NULL
     )`,
  );
  database.exec(
    `CREATE TABLE IF NOT EXISTS session_search_docs (
       doc_rowid INTEGER PRIMARY KEY,
       session_id TEXT NOT NULL,
       kind TEXT NOT NULL
     )`,
  );
  database.exec(
    'CREATE INDEX IF NOT EXISTS session_search_docs_session ON session_search_docs (session_id, kind)',
  );
  try {
    database.exec(
      `CREATE VIRTUAL TABLE IF NOT EXISTS session_search USING fts5(
         text,
         session_id UNINDEXED,
         kind UNINDEXED,
         message_id UNINDEXED,
         tokenize = 'trigram'
       )`,
    );
    return true;
  } catch {
    return false;
  }
}

function removeDocuments(database: DatabaseSync, sessionId: string, kind?: string): void {
  const filter = kind === undefined ? '' : ' AND kind = ?';
  const parameters = kind === undefined ? [sessionId] : [sessionId, kind];
  database
    .prepare(
      `DELETE FROM session_search WHERE rowid IN
         (SELECT doc_rowid FROM session_search_docs WHERE session_id = ?${filter})`,
    )
    .run(...parameters);
  database
    .prepare(`DELETE FROM session_search_docs WHERE session_id = ?${filter}`)
    .run(...parameters);
}

function insertDocument(
  database: DatabaseSync,
  sessionId: string,
  kind: string,
  messageId: string,
  text: string,
): void {
  const inserted = database
    .prepare('INSERT INTO session_search (text, session_id, kind, message_id) VALUES (?, ?, ?, ?)')
    .run(text, sessionId, kind, messageId);
  database
    .prepare('INSERT INTO session_search_docs (doc_rowid, session_id, kind) VALUES (?, ?, ?)')
    .run(inserted.lastInsertRowid, sessionId, kind);
}

function applyOperation(database: DatabaseSync, sessionId: string, operation: SearchOperation) {
  if (operation.op === 'title') {
    removeDocuments(database, sessionId, 'title');
    insertDocument(database, sessionId, 'title', '', operation.text);
  } else if (operation.op === 'message') {
    insertDocument(database, sessionId, operation.role, operation.messageId, operation.text);
  } else {
    removeDocuments(database, sessionId);
  }
}

function indexedSequence(database: DatabaseSync, sessionId: string): number | undefined {
  const row = database
    .prepare('SELECT indexed_sequence FROM session_search_state WHERE session_id = ?')
    .get(sessionId);
  return typeof row?.indexed_sequence === 'number' ? row.indexed_sequence : undefined;
}

/**
 * Applies already-persisted events of one Session to the index.
 *
 * Runs inside the caller's transaction under a SAVEPOINT: a failure rolls back
 * only the index change, leaving the Session marked behind so `catchUp` repairs
 * it, and never fails the append. Events are applied only when they directly
 * continue what the index holds; otherwise the Session waits for `catchUp`.
 */
export function indexSessionEvents(
  database: DatabaseSync,
  sessionId: string,
  events: readonly { type: string; payload: unknown; sequence: number }[],
): void {
  const first = events[0];
  const last = events.at(-1);
  if (first === undefined || last === undefined) return;
  const done = indexedSequence(database, sessionId) ?? 0;
  if (done !== first.sequence - 1) return;
  database.exec('SAVEPOINT search_index');
  try {
    for (const event of events) {
      const operation = searchOperationFor(event);
      if (operation !== undefined) applyOperation(database, sessionId, operation);
    }
    database
      .prepare(
        `INSERT INTO session_search_state (session_id, indexed_sequence) VALUES (?, ?)
         ON CONFLICT (session_id) DO UPDATE SET indexed_sequence = excluded.indexed_sequence`,
      )
      .run(sessionId, last.sequence);
    database.exec('RELEASE search_index');
  } catch {
    try {
      database.exec('ROLLBACK TO search_index');
      database.exec('RELEASE search_index');
    } catch {
      // The enclosing transaction decides what happens next.
    }
  }
}

function toDocument(row: Record<string, unknown>): SearchDocument | undefined {
  if (
    typeof row.session_id !== 'string' ||
    typeof row.text !== 'string' ||
    (row.kind !== 'title' && row.kind !== 'user' && row.kind !== 'assistant')
  ) {
    return undefined;
  }
  return {
    sessionId: row.session_id,
    kind: row.kind,
    ...(row.kind === 'title' || typeof row.message_id !== 'string'
      ? {}
      : { messageId: row.message_id }),
    text: row.text,
  };
}

function clampLimit(limit: number): number {
  return Math.min(Math.max(1, Math.trunc(limit)), maxSearchDocuments);
}

function searchFts(database: DatabaseSync, query: SessionSearchQuery): SearchDocument[] {
  const limit = clampLimit(query.limit);
  const sessions = JSON.stringify(query.sessionIds);
  const long = codePointLength(query.text) >= 3;
  // trigram needs 3 characters; shorter queries scan only the newest documents.
  const rows = long
    ? database
        .prepare(
          `SELECT session_id, kind, message_id, text FROM session_search
           WHERE session_search MATCH ? AND session_id IN (SELECT value FROM json_each(?))
           ORDER BY rowid DESC LIMIT ?`,
        )
        .all(ftsPhrase(query.text), sessions, limit * 2)
    : database
        .prepare(
          `SELECT session_id, kind, message_id, text FROM
             (SELECT rowid, session_id, kind, message_id, text FROM session_search
              ORDER BY rowid DESC LIMIT ${shortQueryWindow})
           WHERE text LIKE ? ESCAPE '\\' AND session_id IN (SELECT value FROM json_each(?))
           LIMIT ?`,
        )
        .all(`%${escapeLike(query.text)}%`, sessions, limit * 2);
  const documents: SearchDocument[] = [];
  for (const row of rows) {
    const document = toDocument(row);
    if (document !== undefined && containsText(document.text, query.text)) documents.push(document);
    if (documents.length === limit) break;
  }
  return documents;
}

function searchScan(database: DatabaseSync, query: SessionSearchQuery): SearchDocument[] {
  const limit = clampLimit(query.limit);
  const allowed = new Set(query.sessionIds);
  const pattern = `%${escapeLike(JSON.stringify(query.text).slice(1, -1))}%`;
  const documents: { readonly occurredAt: string; readonly document: SearchDocument }[] = [];
  const read = (types: readonly string[], window: number) =>
    database
      .prepare(
        `SELECT session_id, sequence, type, occurred_at, payload_json FROM
           (SELECT session_id, sequence, type, occurred_at, event_id, payload_json
              FROM session_events WHERE type IN (${types.map(() => '?').join(',')})
              ORDER BY occurred_at DESC, event_id DESC LIMIT ${window})
         WHERE payload_json LIKE ? ESCAPE '\\'`,
      )
      .all(...types, pattern);
  const latestTitle = database.prepare(
    `SELECT 1 FROM session_events
     WHERE session_id = ? AND type = 'session.renamed' AND sequence > ? LIMIT 1`,
  );
  for (const [types, window] of [
    [['message.created'], scanMessageWindow],
    [['session.created', 'session.renamed'], scanTitleWindow],
  ] as const) {
    for (const row of read(types, window)) {
      if (
        typeof row.session_id !== 'string' ||
        typeof row.payload_json !== 'string' ||
        typeof row.occurred_at !== 'string' ||
        typeof row.type !== 'string' ||
        typeof row.sequence !== 'number' ||
        !allowed.has(row.session_id)
      ) {
        continue;
      }
      let payload: unknown;
      try {
        payload = JSON.parse(row.payload_json);
      } catch {
        continue;
      }
      const operation = searchOperationFor({ type: row.type, payload });
      if (operation === undefined || operation.op === 'delete') continue;
      if (!containsText(operation.text, query.text)) continue;
      if (operation.op === 'title' && latestTitle.get(row.session_id, row.sequence) !== undefined) {
        continue;
      }
      const document: SearchDocument =
        operation.op === 'title'
          ? { sessionId: row.session_id, kind: 'title', text: operation.text }
          : {
              sessionId: row.session_id,
              kind: operation.role,
              messageId: operation.messageId,
              text: operation.text,
            };
      documents.push({ occurredAt: row.occurred_at, document });
    }
  }
  documents.sort((a, b) =>
    a.occurredAt < b.occurredAt ? 1 : a.occurredAt > b.occurredAt ? -1 : 0,
  );
  return documents.slice(0, limit).map((entry) => entry.document);
}

/** Search over the SQLite Store's own connection. */
export function createSqliteSearchIndex(
  database: DatabaseSync,
  options: { readonly fts: boolean; readonly assertOpen: () => void },
): SessionSearchIndex {
  const { fts, assertOpen } = options;
  return {
    mode: fts ? 'fts5' : 'scan',

    async search(query) {
      assertOpen();
      return fts ? searchFts(database, query) : searchScan(database, query);
    },

    async catchUp() {
      assertOpen();
      if (!fts) return { sessions: 0, documents: 0 };
      const behind = database
        .prepare(
          `SELECT e.session_id AS session_id, MAX(e.sequence) AS last_sequence,
                  COALESCE(MAX(s.indexed_sequence), 0) AS done
           FROM session_events e
           LEFT JOIN session_search_state s ON s.session_id = e.session_id
           GROUP BY e.session_id
           HAVING MAX(e.sequence) > COALESCE(MAX(s.indexed_sequence), 0)`,
        )
        .all();
      let sessions = 0;
      let documents = 0;
      for (const row of behind) {
        if (typeof row.session_id !== 'string' || typeof row.done !== 'number') continue;
        assertOpen();
        const sessionId = row.session_id;
        database.exec('BEGIN IMMEDIATE');
        try {
          const done = indexedSequence(database, sessionId) ?? 0;
          const events = database
            .prepare(
              `SELECT sequence, type, payload_json FROM session_events
               WHERE session_id = ? AND sequence > ? ORDER BY sequence ASC`,
            )
            .all(sessionId, done);
          let lastSequence = done;
          for (const event of events) {
            if (typeof event.sequence !== 'number' || typeof event.payload_json !== 'string') {
              continue;
            }
            lastSequence = event.sequence;
            let payload: unknown;
            try {
              payload = JSON.parse(event.payload_json);
            } catch {
              continue;
            }
            const operation = searchOperationFor({ type: String(event.type), payload });
            if (operation === undefined) continue;
            applyOperation(database, sessionId, operation);
            documents += operation.op === 'delete' ? 0 : 1;
          }
          database
            .prepare(
              `INSERT INTO session_search_state (session_id, indexed_sequence) VALUES (?, ?)
               ON CONFLICT (session_id) DO UPDATE SET indexed_sequence = excluded.indexed_sequence`,
            )
            .run(sessionId, lastSequence);
          database.exec('COMMIT');
          sessions += 1;
        } catch (error) {
          try {
            database.exec('ROLLBACK');
          } catch {
            // Keep the original failure.
          }
          throw error;
        }
        // Yield so a large backfill never monopolises the event loop.
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      return { sessions, documents };
    },
  };
}
