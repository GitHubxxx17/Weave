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

const files: string[] = [];
afterEach(async () => {
  await Promise.all(
    files
      .splice(0)
      .flatMap((file) => [
        rm(file, { force: true }),
        rm(`${file}-wal`, { force: true }),
        rm(`${file}-shm`, { force: true }),
      ]),
  );
});

function temporaryFile(): string {
  const file = join(tmpdir(), `weave-search-${randomUUID()}.sqlite`);
  files.push(file);
  return file;
}

const message = (
  messageId: string,
  role: 'user' | 'assistant',
  text: string,
  extra: readonly Record<string, unknown>[] = [],
): NewSessionEvent =>
  ({
    type: 'message.created',
    payload: { messageId, message: { role, content: [...extra, { type: 'text', text }] } },
  }) as NewSessionEvent;

const created = (title?: string): NewSessionEvent => ({
  type: 'session.created',
  payload: title === undefined ? {} : { title },
});

async function ids(store: SessionEventStore, text: string, sessions: readonly string[]) {
  const documents = await store.searchIndex!.search({ text, sessionIds: sessions, limit: 50 });
  return documents.map(
    (document) => `${document.sessionId}:${document.kind}:${document.messageId ?? ''}`,
  );
}

describe('FTS5 availability', () => {
  it('the built-in SQLite supports FTS5 with the trigram tokenizer', () => {
    const database = new DatabaseSync(':memory:');
    database.exec("CREATE VIRTUAL TABLE probe USING fts5(text, tokenize = 'trigram')");
    database.prepare('INSERT INTO probe (text) VALUES (?)').run('会话投影缓存');
    expect(
      database.prepare('SELECT text FROM probe WHERE probe MATCH ?').all('"投影缓"'),
    ).toHaveLength(1);
    database.close();
  });

  it('reports fts5 mode and scan mode when forced', async () => {
    const fts = createSqliteSessionEventStore({ filename: temporaryFile() });
    const scan = createSqliteSessionEventStore({
      filename: temporaryFile(),
      forceScanSearch: true,
    });
    expect(fts.searchIndex?.mode).toBe('fts5');
    expect(scan.searchIndex?.mode).toBe('scan');
    await fts.close();
    await scan.close();
  });
});

const variants: readonly (readonly [string, () => SessionEventStore])[] = [
  ['SQLite FTS5', () => createSqliteSessionEventStore({ filename: temporaryFile() })],
  [
    'SQLite scan fallback',
    () => createSqliteSessionEventStore({ filename: temporaryFile(), forceScanSearch: true }),
  ],
  ['in-memory', () => createInMemorySessionEventStore()],
];

describe.each(variants)('%s search', (_name, create) => {
  it('finds titles and user and assistant text, newest first, and ignores everything else', async () => {
    const store = create();
    await store.append('s1', [
      created('修复会话投影缓存'),
      message('m1', 'user', '请检查投影缓存为什么变慢'),
      message('m2', 'assistant', '缓存失效发生在重启之后', [
        { type: 'reasoning', text: '秘密思考内容 zebra' },
      ]),
      {
        type: 'tool-result.created',
        payload: {
          turnId: 't',
          stepId: 's',
          toolCallId: 'c',
          name: 'read',
          content: '工具输出 投影缓存',
          truncated: false,
          status: 'completed',
        },
      } as NewSessionEvent,
    ]);
    await new Promise((resolve) => setTimeout(resolve, 3));
    await store.append('s2', [
      created('别的会话'),
      message('n1', 'user', 'Projection CACHE question'),
    ]);
    await store.searchIndex!.catchUp();

    expect((await ids(store, '投影缓存', ['s1', 's2'])).sort()).toEqual([
      's1:title:',
      's1:user:m1',
    ]);
    // 3 characters use the trigram path, 2 use the bounded LIKE path.
    expect((await ids(store, '缓存失', ['s1'])).sort()).toEqual(['s1:assistant:m2']);
    expect((await ids(store, '缓存', ['s1'])).sort()).toEqual(
      ['s1:assistant:m2', 's1:title:', 's1:user:m1'].sort(),
    );
    // Reasoning and tool content are never searchable.
    expect(await ids(store, 'zebra', ['s1'])).toEqual([]);
    expect(await ids(store, '工具输出', ['s1'])).toEqual([]);
    // Case-insensitive, restricted to the allowed sessions.
    expect(await ids(store, 'projection cache', ['s2'])).toEqual(['s2:user:n1']);
    expect(await ids(store, 'projection cache', ['s1'])).toEqual([]);
    await store.close();
  });

  it('treats query text literally', async () => {
    const store = create();
    await store.append('s1', [
      created(),
      message('m1', 'user', '100% 完成 a_b "引号" \\ 反斜杠'),
      message('m2', 'user', '1000 完成 axb'),
    ]);
    expect(await ids(store, '100%', ['s1'])).toEqual(['s1:user:m1']);
    expect(await ids(store, 'a_b', ['s1'])).toEqual(['s1:user:m1']);
    expect(await ids(store, '"引号"', ['s1'])).toEqual(['s1:user:m1']);
    expect(await ids(store, '\\ 反', ['s1'])).toEqual(['s1:user:m1']);
    expect(await ids(store, 'NEAR(', ['s1'])).toEqual([]);
    expect(await ids(store, '* OR 引', ['s1'])).toEqual([]);
    await store.close();
  });

  it('replaces the title on rename and removes everything on delete', async () => {
    const store = create();
    await store.append('s1', [created('旧标题内容'), message('m1', 'user', '一条消息内容')]);
    expect(await ids(store, '旧标题', ['s1'])).toEqual(['s1:title:']);
    await store.append('s1', [{ type: 'session.renamed', payload: { title: '新标题内容' } }]);
    expect(await ids(store, '旧标题', ['s1'])).toEqual([]);
    expect(await ids(store, '新标题', ['s1'])).toEqual(['s1:title:']);
    await store.append('s1', [{ type: 'session.deleted', payload: {} }]);
    if (store.searchIndex?.mode === 'fts5') {
      expect(await ids(store, '新标题', ['s1'])).toEqual([]);
      expect(await ids(store, '一条消息', ['s1'])).toEqual([]);
    }
    await store.close();
  });

  it('bounds the number of returned documents', async () => {
    const store = create();
    await store.append('s1', [
      created(),
      ...Array.from({ length: 30 }, (_, index) =>
        message(`m${index}`, 'user', `重复的内容 ${index}`),
      ),
    ]);
    const found = await store.searchIndex!.search({ text: '重复的', sessionIds: ['s1'], limit: 7 });
    expect(found).toHaveLength(7);
    await store.close();
  });
});

describe('index maintenance in SQLite', () => {
  const legacyTableSql = `
    CREATE TABLE session_events (
      session_id TEXT NOT NULL, sequence INTEGER NOT NULL, event_id TEXT NOT NULL UNIQUE,
      type TEXT NOT NULL, occurred_at TEXT NOT NULL, payload_json TEXT NOT NULL,
      PRIMARY KEY (session_id, sequence))`;

  function seedLegacy(file: string): void {
    const database = new DatabaseSync(file);
    database.exec(legacyTableSql);
    database.exec(
      'CREATE INDEX session_events_type_time ON session_events (type, occurred_at, event_id)',
    );
    database.exec(
      'CREATE INDEX session_events_session_type ON session_events (session_id, type, sequence)',
    );
    const insert = database.prepare(
      'INSERT INTO session_events (session_id, sequence, event_id, type, occurred_at, payload_json) VALUES (?, ?, ?, ?, ?, ?)',
    );
    const rows: [string, number, string, unknown][] = [
      ['old-1', 1, 'session.created', { title: '旧版本创建的会话' }],
      [
        'old-1',
        2,
        'message.created',
        {
          messageId: 'o1',
          message: { role: 'user', content: [{ type: 'text', text: '旧数据库里的用户消息' }] },
        },
      ],
      [
        'old-1',
        3,
        'message.created',
        {
          messageId: 'o2',
          message: { role: 'assistant', content: [{ type: 'text', text: '旧数据库里的回复' }] },
        },
      ],
      ['old-2', 1, 'session.created', { title: '已删除的旧会话' }],
      [
        'old-2',
        2,
        'message.created',
        {
          messageId: 'd1',
          message: { role: 'user', content: [{ type: 'text', text: '删除前的内容' }] },
        },
      ],
      ['old-2', 3, 'session.deleted', {}],
    ];
    rows.forEach(([session, sequence, type, payload], index) =>
      insert.run(
        session,
        sequence,
        `old-${index}`,
        type,
        `2026-11-2${index}T00:00:00.000Z`,
        JSON.stringify(payload),
      ),
    );
    database.exec('PRAGMA user_version = 2');
    database.close();
  }

  it('upgrades a database from the previous schema version and backfills in the background', async () => {
    const file = temporaryFile();
    seedLegacy(file);
    const store = createSqliteSessionEventStore({ filename: file });
    // Opening is cheap: nothing is indexed until catch-up runs.
    expect(await ids(store, '旧数据库', ['old-1', 'old-2'])).toEqual([]);
    const first = await store.searchIndex!.catchUp();
    expect(first.sessions).toBe(2);
    expect(await ids(store, '旧数据库', ['old-1', 'old-2'])).toEqual([
      'old-1:assistant:o2',
      'old-1:user:o1',
    ]);
    expect(await ids(store, '旧版本创建', ['old-1'])).toEqual(['old-1:title:']);
    // The deleted legacy session never becomes searchable.
    expect(await ids(store, '删除前的内容', ['old-2'])).toEqual([]);
    expect(await ids(store, '已删除的旧会话', ['old-2'])).toEqual([]);
    // Repeatable: nothing is behind any more.
    expect((await store.searchIndex!.catchUp()).sessions).toBe(0);
    // New writes keep it current without another catch-up.
    await store.append('old-1', [message('o3', 'user', '升级之后的新消息')]);
    expect(await ids(store, '升级之后', ['old-1'])).toEqual(['old-1:user:o3']);
    expect((await store.read('old-1')).map((event) => event.sequence)).toEqual([1, 2, 3, 4]);
    await store.close();

    const check = new DatabaseSync(file);
    expect(check.prepare('PRAGMA user_version').get()?.user_version).toBe(3);
    expect(check.prepare('SELECT count(*) AS n FROM session_events').get()?.n).toBe(7);
    check.close();
    const reopened = createSqliteSessionEventStore({ filename: file });
    expect((await reopened.searchIndex!.catchUp()).sessions).toBe(0);
    expect(await ids(reopened, '升级之后', ['old-1'])).toEqual(['old-1:user:o3']);
    await reopened.close();
  });

  it('catches up a session that fell behind and keeps appending safe', async () => {
    const file = temporaryFile();
    const store = createSqliteSessionEventStore({ filename: file });
    await store.append('s1', [created('落后的会话'), message('m1', 'user', '第一条内容')]);
    await store.close();
    // Simulate an index lost or dropped: events stay, derived rows go away.
    const database = new DatabaseSync(file);
    database.exec(
      'DELETE FROM session_search; DELETE FROM session_search_docs; DELETE FROM session_search_state',
    );
    database.close();
    const reopened = createSqliteSessionEventStore({ filename: file });
    await reopened.append('s1', [message('m2', 'assistant', '落后之后追加的回复')]);
    // The append did not index (it does not continue the empty index) but succeeded.
    expect(await ids(reopened, '落后之后', ['s1'])).toEqual([]);
    await reopened.searchIndex!.catchUp();
    expect((await ids(reopened, '内容', ['s1'])).sort()).toEqual(['s1:user:m1']);
    expect(await ids(reopened, '落后之后', ['s1'])).toEqual(['s1:assistant:m2']);
    expect(await ids(reopened, '落后的会话', ['s1'])).toEqual(['s1:title:']);
    await reopened.close();
  });

  it('rolls back only the index change when index maintenance fails', async () => {
    const file = temporaryFile();
    const store = createSqliteSessionEventStore({ filename: file });
    await store.append('s1', [created('正常的会话')]);
    await store.close();
    const sabotage = new DatabaseSync(file);
    sabotage.exec(
      "CREATE TRIGGER sabotage BEFORE INSERT ON session_search_docs BEGIN SELECT RAISE(ABORT, 'index failure'); END",
    );
    sabotage.close();
    const reopen = createSqliteSessionEventStore({ filename: file });
    await reopen.append('s1', [message('m1', 'user', '索引失败时仍然写入')]);
    expect((await reopen.read('s1')).map((event) => event.type)).toEqual([
      'session.created',
      'message.created',
    ]);
    expect(await ids(reopen, '索引失败', ['s1'])).toEqual([]);
    await reopen.close();
    const repair = new DatabaseSync(file);
    repair.exec('DROP TRIGGER sabotage');
    repair.close();
    const healed = createSqliteSessionEventStore({ filename: file });
    await healed.searchIndex!.catchUp();
    expect(await ids(healed, '索引失败', ['s1'])).toEqual(['s1:user:m1']);
    await healed.close();
  });
});
