import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createInMemorySessionEventStore,
  createSqliteSessionEventStore,
  type NewSessionEvent,
  type SessionEventStore,
} from '../src/index.js';

const temporaryFiles: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryFiles
      .splice(0)
      .flatMap((file) => [
        rm(file, { force: true }),
        rm(`${file}-wal`, { force: true }),
        rm(`${file}-shm`, { force: true }),
      ]),
  );
});

function temporaryFile(): string {
  const file = join(tmpdir(), `weave-history-${randomUUID()}.sqlite`);
  temporaryFiles.push(file);
  return file;
}

function accepted(
  executionId: string,
  text: string,
  extra: Record<string, unknown> = {},
): NewSessionEvent {
  return {
    type: 'execution.accepted',
    payload: {
      executionId,
      requestId: `request-${executionId}`,
      requestDigest: 'a'.repeat(64),
      turnId: `turn-${executionId}`,
      userMessageId: `user-${executionId}`,
      input: {
        userMessage: {
          role: 'user',
          content: [
            { type: 'text', text },
            ...(extra.image === true
              ? [{ type: 'image', mediaType: 'image/png', data: 'QUJD'.repeat(1000) }]
              : []),
            { type: 'text', text: 'second' },
          ],
        },
        provider: 'mock',
        model: 'test-model',
        permissionMode: 'ask',
      },
    },
  } as NewSessionEvent;
}

function queued(executionId: string, text: string): NewSessionEvent {
  const event = accepted(executionId, text);
  const payload = event.payload as { input: Record<string, unknown> };
  return {
    ...event,
    payload: {
      ...payload,
      dispatch: 'queued',
      runInput: { ...payload.input, useProviderDefaults: false },
    },
  } as NewSessionEvent;
}

const stores: readonly (readonly [string, () => SessionEventStore])[] = [
  ['SQLite', () => createSqliteSessionEventStore({ filename: temporaryFile() })],
  ['in-memory', () => createInMemorySessionEventStore()],
];

describe.each(stores)('%s execution history reader', (_name, create) => {
  it('lists acceptance metadata newest first with cursor paging and since', async () => {
    const store = create();
    const reader = store.executionHistory!;
    for (const session of ['s1', 's2']) {
      await store.append(session, [{ type: 'session.created', payload: {} }]);
    }
    const order: string[] = [];
    for (let index = 0; index < 5; index++) {
      const session = index % 2 === 0 ? 's1' : 's2';
      await store.append(session, [
        accepted(`e${index}`, `hello ${index}`, { image: index === 2 }),
      ]);
      order.push(`e${index}`);
      await new Promise((resolve) => setTimeout(resolve, 3));
    }
    const first = await reader.listExecutionAcceptances({ limit: 2 });
    expect(first.map((item) => item.executionId)).toEqual(['e4', 'e3']);
    expect(first[0]).toMatchObject({
      sessionId: 's1',
      turnId: 'turn-e4',
      userMessageId: 'user-e4',
      provider: 'mock',
      model: 'test-model',
      preview: 'hello 4\nsecond',
    });
    const last = first.at(-1)!;
    const second = await reader.listExecutionAcceptances({
      limit: 10,
      before: { occurredAt: last.occurredAt, eventId: last.eventId },
    });
    expect(second.map((item) => item.executionId)).toEqual(['e2', 'e1', 'e0']);
    // An image-bearing acceptance exposes text only, never image data.
    expect(JSON.stringify(second[0])).not.toContain('QUJD');
    const since = await reader.listExecutionAcceptances({
      limit: 10,
      since: second[1]!.occurredAt,
    });
    expect(since.map((item) => item.executionId)).toContain('e4');
    expect(since.every((item) => item.occurredAt >= second[1]!.occurredAt)).toBe(true);
    await store.close();
  });

  it('reads claim and terminal facts for one session', async () => {
    const store = create();
    await store.append('s1', [
      { type: 'session.created', payload: {} },
      queued('e1', 'x'),
      { type: 'execution.claimed', payload: { executionId: 'e1' } },
      { type: 'execution.finished', payload: { executionId: 'e1', status: 'completed' } },
    ] as NewSessionEvent[]);
    const facts = await store.executionHistory!.readExecutionLifecycle('s1');
    expect(facts.claimed).toEqual(['e1']);
    expect(facts.finished).toMatchObject([{ executionId: 'e1', status: 'completed', sequence: 4 }]);
    expect((await store.executionHistory!.readExecutionLifecycle('s1', 4)).finished).toEqual([]);
    const [first] = await store.executionHistory!.listExecutionAcceptances({ limit: 1 });
    expect(first?.dispatch).toBe('queued');
    await store.close();
  });
});

describe('SQLite execution-history migration', () => {
  const version1TableSql = `
    CREATE TABLE session_events (
      session_id TEXT NOT NULL,
      sequence INTEGER NOT NULL,
      event_id TEXT NOT NULL UNIQUE,
      type TEXT NOT NULL,
      occurred_at TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      PRIMARY KEY (session_id, sequence)
    )`;

  function indexNames(file: string): string[] {
    const database = new DatabaseSync(file);
    try {
      return database
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'session_events_%'",
        )
        .all()
        .map((row) => String(row.name))
        .sort();
    } finally {
      database.close();
    }
  }

  it('upgrades a database created by the previous schema version without losing rows', async () => {
    const file = temporaryFile();
    const seed = new DatabaseSync(file);
    seed.exec(version1TableSql);
    const insert = seed.prepare(
      `INSERT INTO session_events
        (session_id, sequence, event_id, type, occurred_at, payload_json)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    insert.run(
      'old',
      1,
      'ev-1',
      'session.created',
      '2026-11-20T00:00:00.000Z',
      '{"title":"旧会话"}',
    );
    insert.run(
      'old',
      2,
      'ev-2',
      'execution.accepted',
      '2026-11-20T00:00:01.000Z',
      JSON.stringify(accepted('legacy-exec', '旧版本创建的请求').payload),
    );
    seed.exec('PRAGMA user_version = 1');
    expect(indexNames(file)).toEqual([]);
    seed.close();

    const upgraded = createSqliteSessionEventStore({ filename: file });
    const events = await upgraded.read('old');
    expect(events.map((event) => event.eventId)).toEqual(['ev-1', 'ev-2']);
    expect(events[0]?.payload).toEqual({ title: '旧会话' });
    const [item] = await upgraded.executionHistory!.listExecutionAcceptances({ limit: 5 });
    expect(item).toMatchObject({ executionId: 'legacy-exec', preview: '旧版本创建的请求\nsecond' });
    await upgraded.close();

    expect(indexNames(file)).toEqual(['session_events_session_type', 'session_events_type_time']);
    const check = new DatabaseSync(file);
    expect(check.prepare('PRAGMA user_version').get()?.user_version).toBe(3);
    check.close();

    // Opening again is a no-op and keeps every row.
    const reopened = createSqliteSessionEventStore({ filename: file });
    expect((await reopened.read('old')).length).toBe(2);
    await reopened.close();
  });

  it('is repeatable when the indexes already exist at an older user_version', async () => {
    const file = temporaryFile();
    const seed = new DatabaseSync(file);
    seed.exec(version1TableSql);
    seed.exec(
      'CREATE INDEX session_events_type_time ON session_events (type, occurred_at, event_id)',
    );
    seed.exec('PRAGMA user_version = 1');
    seed.close();
    const store = createSqliteSessionEventStore({ filename: file });
    await store.close();
    expect(indexNames(file)).toEqual(['session_events_session_type', 'session_events_type_time']);
  });

  it('uses the new indexes for the history queries', async () => {
    const file = temporaryFile();
    const store = createSqliteSessionEventStore({ filename: file });
    await store.close();
    const database = new DatabaseSync(file);
    const plan = (sql: string): string =>
      database
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all()
        .map((row) => String(row.detail))
        .join(' | ');
    expect(
      plan(
        "SELECT * FROM session_events WHERE type = 'execution.accepted' ORDER BY occurred_at DESC, event_id DESC LIMIT 5",
      ),
    ).toContain('session_events_type_time');
    expect(
      plan(
        "SELECT * FROM session_events WHERE session_id = 's' AND type IN ('execution.claimed','execution.finished') AND sequence > 0",
      ),
    ).toContain('session_events_session_type');
    database.close();
  });
});
