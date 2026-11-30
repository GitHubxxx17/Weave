import { AgentExecutionError, createContextCompactor, createRuntime } from '@weave/runtime';
import type { LlmClient } from '@weave/llm';
import { createInMemorySessionEventStore, type NewSessionEvent } from '@weave/session';
import { createInMemoryProjectStore } from '@weave/workspace';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import type { SessionCompactionService } from '../src/session-compact-api.js';
import { createSessionService } from '../src/session-service.js';

const resources: Array<{ close: () => Promise<void> }> = [];

afterEach(async () => {
  await Promise.all(resources.splice(0).map((resource) => resource.close()));
});

function turn(index: number): NewSessionEvent[] {
  const turnId = `turn-${index}`;
  const userMessageId = `user-${index}`;
  return [
    {
      type: 'message.created',
      payload: {
        messageId: userMessageId,
        message: { role: 'user', content: [{ type: 'text', text: `问题 ${index}` }] },
      },
    },
    { type: 'turn.started', payload: { turnId, userMessageId } },
    {
      type: 'message.created',
      payload: {
        messageId: `reply-${index}`,
        message: { role: 'assistant', content: [{ type: 'text', text: `回答 ${index}` }] },
      },
    },
    { type: 'turn.completed', payload: { turnId, status: 'completed' } },
  ];
}

const summarizer: LlmClient = {
  async *stream() {
    yield { type: 'text-delta', text: '摘要：前几轮问答。' } as const;
    yield { type: 'finish', reason: 'stop' } as const;
  },
};

async function createCompactApp(options: { readonly turns: number; readonly busy?: boolean }) {
  const runtime = createRuntime();
  await runtime.start();
  const projectStore = createInMemoryProjectStore();
  const sessionStore = createInMemorySessionEventStore();
  const sessionService = createSessionService({ projectStore, sessionStore });
  const project = await projectStore.createProject({ name: 'Weave', folderName: 'weave' });
  const session = await sessionService.create(project.id, '压缩');
  await sessionStore.append(
    session.id,
    Array.from({ length: options.turns }, (_, index) => turn(index + 1)).flat(),
  );
  const compactor = createContextCompactor({ llm: summarizer, sessionStore });
  let gateCalls = 0;
  const sessionCompaction: SessionCompactionService = {
    compact: async (input) => {
      gateCalls += 1;
      // Stands in for the execution service's Session gate.
      if (options.busy === true) {
        throw new AgentExecutionError('execution-busy', 'Session already has an active execution');
      }
      return compactor.compact({
        sessionId: input.sessionId,
        provider: input.provider,
        model: input.model,
        trigger: 'manual',
        hasCurrentTurn: false,
        signal: input.signal,
      });
    },
  };
  resources.push({ close: () => runtime.stop() }, projectStore, sessionStore);
  return {
    app: createApp(runtime, { projectStore, sessionService, sessionCompaction }),
    session,
    sessionStore,
    gateCalls: () => gateCalls,
  };
}

const post = (app: ReturnType<typeof createApp>, id: string, body: unknown) =>
  app.request(`/sessions/${id}/compact`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

describe('POST /sessions/:sessionId/compact', () => {
  it('writes a manual context.compacted fact and reports it', async () => {
    const { app, session, sessionStore } = await createCompactApp({ turns: 5 });

    const response = await post(app, session.id, { provider: 'mock', model: 'm' });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      status: 'compacted',
      compaction: { trigger: 'manual', coveredThroughMessageId: 'reply-3', provider: 'mock' },
    });
    const events = await sessionStore.read(session.id);
    expect(events.filter((event) => event.type === 'context.compacted')).toHaveLength(1);
    const detail = await (await app.request(`/sessions/${session.id}`)).json();
    expect(detail.compactions).toHaveLength(1);
    expect(detail.compactions[0].summary).toBe('摘要：前几轮问答。');
  });

  it('answers 200 skipped when there is nothing older to compact', async () => {
    const { app, session, sessionStore } = await createCompactApp({ turns: 2 });
    const response = await post(app, session.id, { provider: 'mock', model: 'm' });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'skipped', reason: 'nothing-to-compact' });
    expect(
      (await sessionStore.read(session.id)).some((event) => event.type === 'context.compacted'),
    ).toBe(false);
  });

  it('refuses with 409 and a reason while the Session has a running or queued execution', async () => {
    const { app, session, sessionStore, gateCalls } = await createCompactApp({
      turns: 5,
      busy: true,
    });
    const response = await post(app, session.id, { provider: 'mock', model: 'm' });
    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body.error.code).toBe('execution-busy');
    expect(body.error.message).toContain('正在运行或排队');
    expect(gateCalls()).toBe(1);
    expect(
      (await sessionStore.read(session.id)).some((event) => event.type === 'context.compacted'),
    ).toBe(false);
  });

  it('rejects invalid bodies, unknown Sessions and archived Sessions', async () => {
    const { app, session } = await createCompactApp({ turns: 5 });
    expect((await post(app, session.id, { provider: 'mock' })).status).toBe(400);
    expect((await post(app, session.id, { provider: 'mock', model: 'm', extra: 1 })).status).toBe(
      400,
    );
    expect((await post(app, 'missing', { provider: 'mock', model: 'm' })).status).toBe(404);
    await app.request(`/sessions/${session.id}/archive`, { method: 'POST' });
    const archived = await post(app, session.id, { provider: 'mock', model: 'm' });
    expect(archived.status).toBe(409);
    expect(await archived.json()).toMatchObject({ error: { code: 'session-archived' } });
  });

  it('reports an unusable provider as 400 and records why', async () => {
    const runtime = createRuntime();
    await runtime.start();
    const projectStore = createInMemoryProjectStore();
    const sessionStore = createInMemorySessionEventStore();
    const sessionService = createSessionService({ projectStore, sessionStore });
    const project = await projectStore.createProject({ name: 'W', folderName: 'w' });
    const session = await sessionService.create(project.id);
    await sessionStore.append(session.id, Array.from({ length: 5 }, (_, i) => turn(i + 1)).flat());
    resources.push({ close: () => runtime.stop() }, projectStore, sessionStore);
    const compactor = createContextCompactor({
      llmRegistry: { get: () => undefined, getDescriptor: () => undefined } as never,
      sessionStore,
    });
    const app = createApp(runtime, {
      projectStore,
      sessionService,
      sessionCompaction: {
        compact: (input) =>
          compactor.compact({ ...input, trigger: 'manual', hasCurrentTurn: false }),
      },
    });
    const response = await post(app, session.id, { provider: 'nope', model: 'm' });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: 'agent-provider-unavailable' } });
    expect(
      (await sessionStore.read(session.id)).find(
        (event) => event.type === 'context.compaction-failed',
      )?.payload,
    ).toMatchObject({ trigger: 'manual', reason: 'agent-provider-unavailable' });
  });

  it('answers 503 when compaction is not configured', async () => {
    const runtime = createRuntime();
    await runtime.start();
    resources.push({ close: () => runtime.stop() });
    const response = await post(createApp(runtime, {}), 's1', { provider: 'p', model: 'm' });
    expect(response.status).toBe(503);
  });
});
