import { describe, expect, it } from 'vitest';
import {
  createInMemorySessionEventStore,
  createSessionProjectionCache,
  newSessionEventSchema,
  projectSession,
  SessionProjectionError,
  type NewSessionEvent,
  type SessionEvent,
  type SessionEventType,
} from '../src/index.js';

function event<T extends SessionEventType>(
  sequence: number,
  type: T,
  payload: Extract<SessionEvent, { type: T }>['payload'],
): SessionEvent {
  return {
    eventId: `event-${sequence}`,
    sessionId: 'session-1',
    sequence,
    occurredAt: `2026-11-30T00:00:${String(sequence).padStart(2, '0')}.000Z`,
    type,
    payload,
  } as SessionEvent;
}

function userMessage(sequence: number, messageId: string): SessionEvent {
  return event(sequence, 'message.created', {
    messageId,
    message: { role: 'user', content: [{ type: 'text', text: messageId }] },
  });
}

const compacted = (
  overrides: Partial<Extract<SessionEvent, { type: 'context.compacted' }>['payload']> = {},
) => ({
  compactionId: 'c1',
  trigger: 'auto' as const,
  summary: '用户要修复登录问题',
  coveredThroughMessageId: 'm1',
  coveredThroughSequence: 2,
  provider: 'mock',
  model: 'mock-model',
  tokensBefore: 9000,
  tokensAfter: 1200,
  ...overrides,
});

const base = (): SessionEvent[] => [
  event(1, 'session.created', {}),
  userMessage(2, 'm1'),
  userMessage(3, 'm2'),
];

describe('context.compacted projection', () => {
  it('projects the compaction without changing messages', () => {
    const projection = projectSession([
      ...base(),
      event(4, 'context.compacted', compacted({ usage: { inputTokens: 100, outputTokens: 20 } })),
    ]);
    expect(projection.messages).toHaveLength(2);
    expect(projection.compactions).toEqual([
      {
        compactionId: 'c1',
        sequence: 4,
        occurredAt: '2026-11-30T00:00:04.000Z',
        trigger: 'auto',
        summary: '用户要修复登录问题',
        coveredThroughMessageId: 'm1',
        coveredThroughSequence: 2,
        provider: 'mock',
        model: 'mock-model',
        tokensBefore: 9000,
        tokensAfter: 1200,
        usage: { inputTokens: 100, outputTokens: 20 },
      },
    ]);
    expect(projection.lastSequence).toBe(4);
  });

  it('keeps compactions in event order so the last one is in effect', () => {
    const projection = projectSession([
      ...base(),
      event(4, 'context.compacted', compacted()),
      event(
        5,
        'context.compacted',
        compacted({
          compactionId: 'c2',
          coveredThroughMessageId: 'm2',
          coveredThroughSequence: 3,
          trigger: 'manual',
        }),
      ),
    ]);
    expect(projection.compactions.map((item) => item.compactionId)).toEqual(['c1', 'c2']);
  });

  it('ignores a recorded compaction failure', () => {
    const projection = projectSession([
      ...base(),
      event(4, 'context.compaction-failed', { trigger: 'auto', reason: 'compaction-empty' }),
    ]);
    expect(projection.compactions).toEqual([]);
    expect(projection.lastSequence).toBe(4);
  });

  it('rejects a compaction covering an unknown message or a wrong sequence', () => {
    expect(() =>
      projectSession([
        ...base(),
        event(4, 'context.compacted', compacted({ coveredThroughMessageId: 'missing' })),
      ]),
    ).toThrow(SessionProjectionError);
    expect(() =>
      projectSession([
        ...base(),
        event(4, 'context.compacted', compacted({ coveredThroughSequence: 3 })),
      ]),
    ).toThrow(SessionProjectionError);
  });

  it('rejects a duplicate id and a compaction that covers less than the previous one', () => {
    const second = compacted({
      coveredThroughMessageId: 'm2',
      coveredThroughSequence: 3,
      compactionId: 'c2',
    });
    expect(() =>
      projectSession([
        ...base(),
        event(4, 'context.compacted', second),
        event(5, 'context.compacted', compacted({ compactionId: 'c3' })),
      ]),
    ).toThrow(/less history/);
    expect(() =>
      projectSession([
        ...base(),
        event(4, 'context.compacted', compacted()),
        event(5, 'context.compacted', compacted()),
      ]),
    ).toThrow(/more than once/);
  });

  it('rejects compacting an archived Session', () => {
    expect(() =>
      projectSession([
        ...base(),
        event(4, 'session.archived', {}),
        event(5, 'context.compacted', compacted()),
      ]),
    ).toThrow(/archived/);
  });
});

describe('context.compacted schema and store', () => {
  it('requires a non-empty summary and a valid trigger', () => {
    expect(
      newSessionEventSchema.safeParse({
        type: 'context.compacted',
        payload: compacted({ summary: '' }),
      }).success,
    ).toBe(false);
    expect(
      newSessionEventSchema.safeParse({
        type: 'context.compacted',
        payload: compacted({ trigger: 'weird' as never }),
      }).success,
    ).toBe(false);
    expect(
      newSessionEventSchema.safeParse({ type: 'context.compacted', payload: compacted() }).success,
    ).toBe(true);
  });

  it('restores the compaction from the durable log through the projection cache', async () => {
    const store = createInMemorySessionEventStore();
    const events: NewSessionEvent[] = [
      { type: 'session.created', payload: {} },
      {
        type: 'message.created',
        payload: {
          messageId: 'm1',
          message: { role: 'user', content: [{ type: 'text', text: 'hi' }] },
        },
      },
      { type: 'context.compacted', payload: compacted() },
    ];
    await store.append('s', events.slice(0, 2));
    const cache = createSessionProjectionCache(store);
    expect((await cache.project('s')).compactions).toEqual([]);
    await store.append('s', events.slice(2));
    const projected = await cache.project('s');
    expect(projected.compactions).toHaveLength(1);
    expect(projected).toEqual(projectSession(await store.read('s')));
  });
});
