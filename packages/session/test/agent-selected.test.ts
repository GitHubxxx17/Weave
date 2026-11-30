import { describe, expect, it } from 'vitest';
import {
  createInMemorySessionEventStore,
  planSessionFork,
  projectSession,
  type NewSessionEvent,
} from '../src/index.js';

async function read(events: readonly NewSessionEvent[]) {
  const store = createInMemorySessionEventStore();
  await store.append('s', [{ type: 'session.created', payload: {} }, ...events]);
  return store.read('s');
}

describe('agent.selected', () => {
  it('projects the latest selection and returns to the default for "weave"', async () => {
    expect(projectSession(await read([])).agentId).toBeUndefined();
    const picked = await read([{ type: 'agent.selected', payload: { agentId: 'reviewer' } }]);
    expect(projectSession(picked).agentId).toBe('reviewer');
    const switched = await read([
      { type: 'agent.selected', payload: { agentId: 'reviewer' } },
      { type: 'agent.selected', payload: { agentId: 'planner' } },
    ]);
    expect(projectSession(switched).agentId).toBe('planner');
    const reset = await read([
      { type: 'agent.selected', payload: { agentId: 'reviewer' } },
      { type: 'agent.selected', payload: { agentId: 'weave' } },
    ]);
    expect(projectSession(reset).agentId).toBeUndefined();
  });

  it('rejects an invalid agent id', async () => {
    const store = createInMemorySessionEventStore();
    await store.append('s', [{ type: 'session.created', payload: {} }]);
    await expect(
      store.append('s', [{ type: 'agent.selected', payload: { agentId: 'Not Valid' } }]),
    ).rejects.toThrow();
  });

  it('records the Agent in the Turn request snapshot', async () => {
    const events = await read([
      {
        type: 'message.created',
        payload: {
          messageId: 'u1',
          message: { role: 'user', content: [{ type: 'text', text: 'hi' }] },
        },
      },
      {
        type: 'turn.started',
        payload: {
          turnId: 't1',
          userMessageId: 'u1',
          request: {
            provider: 'p',
            model: 'm',
            permissionMode: 'ask',
            agent: { id: 'reviewer', digest: 'a'.repeat(64) },
          },
        },
      },
      { type: 'turn.completed', payload: { turnId: 't1', status: 'completed' } },
    ]);
    expect(projectSession(events).turns[0]?.request?.agent).toEqual({
      id: 'reviewer',
      digest: 'a'.repeat(64),
    });
  });

  it('is copied into a forked Session', async () => {
    const events = await read([
      { type: 'agent.selected', payload: { agentId: 'reviewer' } },
      {
        type: 'message.created',
        payload: {
          messageId: 'u1',
          message: { role: 'user', content: [{ type: 'text', text: 'one' }] },
        },
      },
      {
        type: 'turn.started',
        payload: {
          turnId: 't1',
          userMessageId: 'u1',
          request: { provider: 'p', model: 'm', permissionMode: 'ask' },
        },
      },
      { type: 'turn.completed', payload: { turnId: 't1', status: 'completed' } },
    ]);
    const plan = planSessionFork(events, { sessionId: 's', turnId: 't1', title: 'Fork' });
    expect(plan.events.some((event) => event.type === 'agent.selected')).toBe(true);
  });
});
