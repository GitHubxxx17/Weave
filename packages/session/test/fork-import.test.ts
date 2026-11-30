import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createInMemorySessionEventStore,
  createSqliteSessionEventStore,
  planSessionFork,
  projectSession,
  type ForkedSessionEvent,
  type SessionEventStore,
} from '../src/index.js';

const files: string[] = [];
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(
    files
      .splice(0)
      .flatMap((file) => [rm(file, { force: true }), rm(`${file}-wal`, { force: true })]),
  );
});

const created: ForkedSessionEvent = { type: 'session.created', payload: { title: 'fork' } };
const note = (id: string, occurredAt?: string): ForkedSessionEvent => ({
  type: 'message.created',
  payload: { messageId: id, message: { role: 'user', content: [{ type: 'text', text: id }] } },
  ...(occurredAt === undefined ? {} : { occurredAt }),
});

const stores: ReadonlyArray<readonly [string, () => SessionEventStore]> = [
  ['in-memory', () => createInMemorySessionEventStore()],
  [
    'sqlite',
    () => {
      const filename = join(tmpdir(), `weave-fork-import-${randomUUID()}.sqlite`);
      files.push(filename);
      return createSqliteSessionEventStore({ filename });
    },
  ],
];

describe.each(stores)('importForkedEvents (%s)', (_name, create) => {
  it('keeps supplied times, stamps session.created with now and numbers events from 1', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-30T12:00:00.000Z'));
    const store = await create();
    const imported = await store.importForkedEvents!('f', [
      created,
      note('a', '2026-11-01T00:00:00.000Z'),
      note('b', '2026-11-01T00:00:00.000Z'),
      note('c', '2026-11-02T00:00:00.000Z'),
    ]);
    expect(imported.map((event) => event.sequence)).toEqual([1, 2, 3, 4]);
    expect(imported.map((event) => event.occurredAt)).toEqual([
      '2026-11-30T12:00:00.000Z',
      '2026-11-01T00:00:00.000Z',
      '2026-11-01T00:00:00.000Z',
      '2026-11-02T00:00:00.000Z',
    ]);
    expect(await store.read('f')).toEqual(imported);
    // New facts after the import use the current time.
    const [next] = await store.append('f', [note('d')]);
    expect(next?.occurredAt).toBe('2026-11-30T12:00:00.000Z');
    expect(next?.sequence).toBe(5);
    await store.close();
  });

  it.each([
    ['a Session that already has events', 'existing'],
    ['a decreasing time', 'order'],
    ['a future time', 'future'],
    ['an invalid time', 'invalid'],
    ['an empty batch', 'empty'],
  ])('rejects %s and writes nothing', async (_label, kind) => {
    const store = await create();
    if (kind === 'existing') await store.append('f', [created]);
    const batch: ForkedSessionEvent[] =
      kind === 'order'
        ? [created, note('a', '2026-11-02T00:00:00.000Z'), note('b', '2026-11-01T00:00:00.000Z')]
        : kind === 'future'
          ? [created, note('a', new Date(Date.now() + 3_600_000).toISOString())]
          : kind === 'invalid'
            ? [created, note('a', 'yesterday')]
            : kind === 'empty'
              ? []
              : [created, note('a', '2026-11-01T00:00:00.000Z')];
    await expect(store.importForkedEvents!('f', batch)).rejects.toMatchObject({
      code: 'session-store-invalid-input',
    });
    expect(await store.read('f')).toHaveLength(kind === 'existing' ? 1 : 0);
    await store.close();
  });

  it('refuses a second import into the same Session', async () => {
    const store = await create();
    await store.importForkedEvents!('f', [created]);
    await expect(store.importForkedEvents!('f', [created])).rejects.toMatchObject({
      code: 'session-store-invalid-input',
    });
    expect(await store.read('f')).toHaveLength(1);
    await store.close();
  });

  it('keeps the time and duration of copied turns when a Session is forked', async () => {
    const store = await create();
    const source = createInMemorySessionEventStore();
    vi.useFakeTimers({ toFake: ['Date'] });
    const at = async (iso: string, events: readonly ForkedSessionEvent[]) => {
      vi.setSystemTime(new Date(iso));
      await source.append('s', events);
    };
    await at('2026-11-01T10:00:00.000Z', [{ type: 'session.created', payload: { title: 'T' } }]);
    const request = { provider: 'p', model: 'm', permissionMode: 'ask', reasoningEffort: 'high' };
    const user = (id: string) => note(id);
    await at('2026-11-01T10:00:01.000Z', [user('u1')]);
    await at('2026-11-01T10:00:02.000Z', [
      { type: 'turn.started', payload: { turnId: 't1', userMessageId: 'u1', request } },
    ]);
    await at('2026-11-01T10:00:09.000Z', [
      { type: 'turn.completed', payload: { turnId: 't1', status: 'completed' } },
    ]);
    await at('2026-11-01T10:05:00.000Z', [user('u2')]);
    await at('2026-11-01T10:05:01.000Z', [
      { type: 'turn.started', payload: { turnId: 't2', userMessageId: 'u2', request } },
    ]);
    await at('2026-11-01T10:05:02.000Z', [
      { type: 'turn.completed', payload: { turnId: 't2', status: 'completed' } },
    ]);
    const original = await source.read('s');
    const plan = planSessionFork(original, { sessionId: 's', turnId: 't2', title: 'T（分叉）' });
    vi.setSystemTime(new Date('2026-11-30T12:00:00.000Z'));
    const imported = await store.importForkedEvents!('f', plan.events);

    expect(imported[0]?.occurredAt).toBe('2026-11-30T12:00:00.000Z');
    const copied = imported.slice(1).map((event) => [event.type, event.occurredAt]);
    expect(copied).toEqual(original.slice(1, 4).map((event) => [event.type, event.occurredAt]));
    const turn = projectSession(imported).turns.find((item) => item.turnId === 't1');
    const sourceTurn = projectSession(original).turns.find((item) => item.turnId === 't1');
    expect(turn?.startedAt).toBe(sourceTurn?.startedAt);
    expect(turn?.completedAt).toBe(sourceTurn?.completedAt);
    await store.close();
  });
});
