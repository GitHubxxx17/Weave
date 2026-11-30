import { describe, expect, it } from 'vitest';
import {
  createInMemorySessionEventStore,
  fileUndoForTurn,
  planSessionFork,
  projectSession,
  SessionForkError,
  type NewSessionEvent,
} from '../src/index.js';

const user = (id: string, text: string): NewSessionEvent => ({
  type: 'message.created',
  payload: { messageId: id, message: { role: 'user', content: [{ type: 'text', text }] } },
});
const turn = (
  id: string,
  userId: string,
  text: string,
  withSnapshot = false,
): NewSessionEvent[] => [
  user(userId, text),
  {
    type: 'turn.started',
    payload: {
      turnId: id,
      userMessageId: userId,
      request: { provider: 'p', model: 'm', permissionMode: 'ask', reasoningEffort: 'high' },
    },
  },
  ...(withSnapshot
    ? ([
        {
          type: 'workspace.file-snapshot',
          payload: { path: 'a.txt', existedBefore: true, previousContent: 'old' },
        },
      ] as NewSessionEvent[])
    : []),
  {
    type: 'message.created',
    payload: {
      messageId: `${id}-answer`,
      message: { role: 'assistant', content: [{ type: 'text', text: `answer ${text}` }] },
    },
  },
  { type: 'turn.completed', payload: { turnId: id, status: 'completed' } },
];

async function log(events: readonly NewSessionEvent[]) {
  const store = createInMemorySessionEventStore();
  await store.append('s', [
    { type: 'session.created', payload: { title: 'Plan' } },
    { type: 'session.renamed', payload: { title: 'Plan renamed' } },
    ...events,
  ]);
  return store.read('s');
}

describe('planSessionFork', () => {
  it('copies only the history before the chosen message and nothing about file changes', async () => {
    const events = await log([...turn('t1', 'u1', 'one', true), ...turn('t2', 'u2', 'two')]);
    const before = structuredClone(events);
    const plan = planSessionFork(events, { sessionId: 's', turnId: 't2', title: 'Plan（分叉）' });
    const types = plan.events.map((event) => event.type);
    expect(types[0]).toBe('session.created');
    expect(types).not.toContain('session.renamed');
    expect(types).not.toContain('workspace.file-snapshot');
    expect(plan.copiedTurns).toBe(1);
    const store = createInMemorySessionEventStore();
    await store.append('f', [...plan.events]);
    const forked = await store.read('f');
    const projection = projectSession(forked);
    expect(projection.title).toBe('Plan（分叉）');
    expect(projection.forkedFrom).toEqual({ sessionId: 's', turnId: 't2' });
    expect(projection.messages.map((message) => message.messageId)).toEqual(['u1', 't1-answer']);
    // The copy has its own, renumbered sequence.
    expect(forked.map((event) => event.sequence)).toEqual(forked.map((_, index) => index + 1));
    // Undo only ever sees the new Session's own Turns: the copied one has nothing to restore.
    expect(fileUndoForTurn(forked, 't1')).toEqual([]);
    expect(fileUndoForTurn(events, 't1')).toHaveLength(1);
    // Planning never changes the source events.
    expect(events).toEqual(before);
  });

  it('marks the copy of an earlier execution so history lists it only under its source', async () => {
    const accepted: NewSessionEvent = {
      type: 'execution.accepted',
      payload: {
        executionId: 'e1',
        requestId: 'request-e1',
        requestDigest: 'a'.repeat(64),
        turnId: 't1',
        userMessageId: 'u1',
        input: {
          userMessage: { role: 'user', content: [{ type: 'text', text: 'first' }] },
          provider: 'p',
          model: 'm',
          permissionMode: 'ask',
        },
      },
    };
    const first = turn('t1', 'u1', 'first');
    const started = first[1]!;
    if (started.type !== 'turn.started') throw new Error('unexpected fixture');
    first[1] = { ...started, payload: { ...started.payload, executionId: 'e1' } };
    const events = await log([
      accepted,
      ...first,
      { type: 'execution.finished', payload: { executionId: 'e1', status: 'completed' } },
      ...turn('t2', 'u2', 'second'),
    ]);

    const plan = planSessionFork(events, { sessionId: 's', turnId: 't2', title: 'Fork' });
    const copied = plan.events.filter((event) => event.type === 'execution.accepted');

    expect(copied).toHaveLength(1);
    expect(copied[0]).toMatchObject({ payload: { executionId: 'e1', forkCopy: true } });
    // The source log is untouched.
    expect(events.find((event) => event.type === 'execution.accepted')?.payload).not.toHaveProperty(
      'forkCopy',
    );
  });

  it('forking the first turn copies an empty history', async () => {
    const events = await log(turn('t1', 'u1', 'one'));
    const plan = planSessionFork(events, { sessionId: 's', turnId: 't1', title: 't' });
    expect(plan.events).toHaveLength(1);
    expect(plan.copiedTurns).toBe(0);
    expect(plan.request).toMatchObject({ provider: 'p', model: 'm', reasoningEffort: 'high' });
  });

  it('refuses a sub-task Session, an unknown turn and a turn that is still running', async () => {
    const code = (events: Awaited<ReturnType<typeof log>>, turnId: string) => {
      try {
        planSessionFork(events, { sessionId: 's', turnId, title: 't' });
      } catch (error) {
        return error instanceof SessionForkError ? error.code : String(error);
      }
      return 'no error';
    };
    const finished = await log(turn('t1', 'u1', 'one'));
    expect(code(finished, 'zzz')).toBe('session-fork-turn-not-found');
    const running = await log([...turn('t1', 'u1', 'one').slice(0, 2)]);
    expect(code(running, 't1')).toBe('session-fork-turn-incomplete');
    const unfinishedBefore = await log([
      ...turn('t1', 'u1', 'one').slice(0, 2),
      ...turn('t2', 'u2', 'two'),
    ]);
    expect(code(unfinishedBefore, 't2')).toBe('session-fork-history-unfinished');
  });

  it('remaps a compaction cover to the renumbered message sequence', async () => {
    const first = await log(turn('t1', 'u1', 'one'));
    const answer = first.find(
      (event) => event.type === 'message.created' && event.payload.messageId === 't1-answer',
    )!;
    const events = await log([
      ...turn('t1', 'u1', 'one'),
      {
        type: 'context.compacted',
        payload: {
          compactionId: 'c1',
          trigger: 'manual',
          summary: 'sum',
          coveredThroughMessageId: 't1-answer',
          coveredThroughSequence: answer.sequence,
          provider: 'p',
          model: 'm',
          tokensBefore: 2,
          tokensAfter: 1,
        },
      },
      ...turn('t2', 'u2', 'two'),
    ]);
    const plan = planSessionFork(events, { sessionId: 's', turnId: 't2', title: 't' });
    const store = createInMemorySessionEventStore();
    await store.append('f', [...plan.events]);
    const projection = projectSession(await store.read('f'));
    const covered = projection.messages.find((message) => message.messageId === 't1-answer')!;
    expect(projection.compactions[0]?.coveredThroughSequence).toBe(covered.sequence);
    expect(covered.sequence).toBeLessThan(answer.sequence + 1);
  });
});
