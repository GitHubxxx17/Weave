import { describe, expect, it } from 'vitest';
import { executionFinishedPayloadSchema } from '../src/execution-events.js';
import {
  createInMemorySessionEventStore,
  executionAcceptedPayloadSchema,
  projectAgentExecutionQueue,
  projectSession,
  type NewSessionEvent,
} from '../src/index.js';

const input = (text: string) =>
  ({
    userMessage: { role: 'user', content: [{ type: 'text', text }] },
    provider: 'mock',
    model: 'test',
    permissionMode: 'ask',
  }) as const;
const accepted = (id: string, extra: Record<string, unknown> = {}): NewSessionEvent =>
  ({
    type: 'execution.accepted',
    payload: {
      executionId: id,
      requestId: id,
      requestDigest: 'a'.repeat(64),
      turnId: `turn-${id}`,
      userMessageId: `user-${id}`,
      input: input(id),
      dispatch: 'queued',
      runInput: { ...input(id), useProviderDefaults: false },
      ...extra,
    },
  }) as NewSessionEvent;
const turnStart = (id: string): NewSessionEvent[] => [
  { type: 'message.created', payload: { messageId: `user-${id}`, message: input(id).userMessage } },
  {
    type: 'turn.started',
    payload: {
      turnId: `turn-${id}`,
      userMessageId: `user-${id}`,
      executionId: id,
      request: {
        provider: 'mock',
        model: 'test',
        permissionMode: 'ask',
        useProviderDefaults: false,
      },
    },
  },
];
const inserted = (id: string, into: string): NewSessionEvent[] => [
  { type: 'message.created', payload: { messageId: `user-${id}`, message: input(id).userMessage } },
  {
    type: 'execution.finished',
    payload: {
      executionId: id,
      status: 'completed',
      reason: 'inserted',
      insertedInto: { executionId: into, turnId: `turn-${into}` },
    },
  },
];

describe('execution insert facts', () => {
  it('requires delivery and its target together and forbids skills', () => {
    const payload = (
      accepted('i', { delivery: 'insert', insertTarget: 'a' }) as { payload: unknown }
    ).payload;
    expect(executionAcceptedPayloadSchema.safeParse(payload).success).toBe(true);
    const lone = (accepted('i', { delivery: 'insert' }) as { payload: unknown }).payload;
    expect(executionAcceptedPayloadSchema.safeParse(lone).success).toBe(false);
    const target = (accepted('i', { insertTarget: 'a' }) as { payload: unknown }).payload;
    expect(executionAcceptedPayloadSchema.safeParse(target).success).toBe(false);
    const skills = {
      ...(payload as Record<string, unknown>),
      input: {
        ...input('i'),
        skills: [{ id: 's', instructionSha256: 'a'.repeat(64), bundleSha256: 'b'.repeat(64) }],
      },
    };
    expect(executionAcceptedPayloadSchema.safeParse(skills).success).toBe(false);
  });

  it('only allows the inserted finish shape', () => {
    const base = { executionId: 'i', insertedInto: { executionId: 'a', turnId: 't' } };
    expect(
      executionFinishedPayloadSchema.safeParse({ ...base, status: 'completed', reason: 'inserted' })
        .success,
    ).toBe(true);
    expect(executionFinishedPayloadSchema.safeParse({ ...base, status: 'completed' }).success).toBe(
      false,
    );
    expect(
      executionFinishedPayloadSchema.safeParse({ ...base, status: 'failed', reason: 'inserted' })
        .success,
    ).toBe(false);
  });

  it('projects an insert as a user message of the running Turn and leaves the queue', async () => {
    const events = [
      { type: 'session.created', payload: {} },
      accepted('a'),
      { type: 'execution.claimed', payload: { executionId: 'a' } },
      ...turnStart('a'),
      accepted('i', { delivery: 'insert', insertTarget: 'a' }),
      ...inserted('i', 'a'),
    ] as NewSessionEvent[];
    const log = createInMemorySessionEventStore();
    await log.append('s2', events);
    const read = await log.read('s2');
    const queue = projectAgentExecutionQueue(read);
    expect(queue.active?.executionId).toBe('a');
    expect(queue.queued).toEqual([]);
    expect(queue.executions.find((item) => item.executionId === 'i')).toMatchObject({
      status: 'completed',
      reason: 'inserted',
      delivery: 'insert',
      insertTarget: 'a',
    });
    const session = projectSession(read);
    expect(session.turns).toHaveLength(1);
    expect(session.messages.find((item) => item.messageId === 'user-i')).toMatchObject({
      turnId: 'turn-a',
      delivery: 'insert',
    });
    expect(session.messages.find((item) => item.messageId === 'user-a')?.delivery).toBeUndefined();
  });

  it('rejects an insert into a different run, a finished run or a message that was never created', async () => {
    const run = [
      { type: 'session.created', payload: {} },
      accepted('a'),
      { type: 'execution.claimed', payload: { executionId: 'a' } },
      ...turnStart('a'),
    ] as NewSessionEvent[];
    const attempt = async (tail: NewSessionEvent[]) => {
      const log = createInMemorySessionEventStore();
      await log.append('x', [...run, ...tail]);
      const read = await log.read('x');
      projectAgentExecutionQueue(read);
      projectSession(read);
    };
    await expect(
      attempt([
        accepted('i', { delivery: 'insert', insertTarget: 'other' }),
        ...inserted('i', 'a'),
      ]),
    ).rejects.toThrow();
    await expect(
      attempt([
        accepted('i', { delivery: 'insert', insertTarget: 'a' }),
        {
          type: 'turn.completed',
          payload: { turnId: 'turn-a', status: 'completed' },
        } as NewSessionEvent,
        { type: 'execution.finished', payload: { executionId: 'a', status: 'completed' } },
        ...inserted('i', 'a'),
      ]),
    ).rejects.toThrow();
    await expect(
      attempt([
        accepted('i', { delivery: 'insert', insertTarget: 'a' }),
        {
          type: 'execution.finished',
          payload: {
            executionId: 'i',
            status: 'completed',
            reason: 'inserted',
            insertedInto: { executionId: 'a', turnId: 'turn-a' },
          },
        },
      ]),
    ).rejects.toThrow();
  });
});
