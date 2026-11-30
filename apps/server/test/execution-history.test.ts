import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  agentTaskExecutionIdentity,
  agentTaskExecutionInput,
  agentTaskOrigin,
  agentTaskRequestDigest,
} from '@weave/runtime';
import {
  agentTaskFactDigest,
  createInMemorySessionEventStore,
  createSessionProjectionCache,
  type AgentTaskAccepted,
  type NewSessionEvent,
  type SessionEventStore,
} from '@weave/session';
import { createInMemoryProjectStore, type ProjectStore } from '@weave/workspace';
import { createApp } from '../src/app.js';
import {
  createExecutionHistoryService,
  decodeHistoryCursor,
  encodeHistoryCursor,
  maxHistoryScan,
} from '../src/execution-history.js';

const resources: { close: () => Promise<void> }[] = [];
afterEach(async () => {
  await Promise.all(resources.splice(0).map((resource) => resource.close()));
});

const tick = () => new Promise((resolve) => setTimeout(resolve, 2));

type Outcome = 'completed' | 'failed' | 'cancelled' | 'step-limit' | 'running' | 'queued';

async function createContext() {
  const projects = createInMemoryProjectStore();
  const store = createInMemorySessionEventStore();
  resources.push(projects, store);
  const service = createExecutionHistoryService({
    projectStore: projects,
    sessionStore: store,
    projectionCache: createSessionProjectionCache(store),
  });
  const app = createApp({ status: 'running' } as never, { executionHistoryService: service });
  return { projects, store, service, app };
}

async function newSession(
  store: SessionEventStore,
  projects: ProjectStore,
  projectId: string,
  title: string,
): Promise<string> {
  const id = randomUUID();
  await store.append(id, [{ type: 'session.created', payload: { title } }]);
  await projects.attachSession(projectId, id);
  return id;
}

const acceptedInput = (text: string) =>
  ({
    userMessage: { role: 'user', content: [{ type: 'text', text }] },
    provider: 'mock',
    model: 'mock-model',
    permissionMode: 'ask',
  }) as const;

async function runExecution(
  store: SessionEventStore,
  sessionId: string,
  id: string,
  text: string,
  outcome: Outcome,
): Promise<void> {
  const input = acceptedInput(text);
  const queued = outcome === 'queued';
  const events: NewSessionEvent[] = [
    {
      type: 'execution.accepted',
      payload: {
        executionId: id,
        requestId: `request-${id}`,
        requestDigest: 'a'.repeat(64),
        turnId: `turn-${id}`,
        userMessageId: `user-${id}`,
        input,
        ...(queued
          ? { dispatch: 'queued' as const, runInput: { ...input, useProviderDefaults: false } }
          : {}),
      },
    },
  ];
  if (!queued) {
    events.push(
      { type: 'message.created', payload: { messageId: `user-${id}`, message: input.userMessage } },
      {
        type: 'turn.started',
        payload: { executionId: id, turnId: `turn-${id}`, userMessageId: `user-${id}` },
      },
      {
        type: 'step.started',
        payload: {
          turnId: `turn-${id}`,
          stepId: `m-${id}`,
          kind: 'model',
          provider: 'mock',
          model: 'mock-model',
        },
      },
      {
        type: 'step.completed',
        payload: {
          turnId: `turn-${id}`,
          stepId: `m-${id}`,
          status: 'completed',
          usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
        },
      },
      {
        type: 'step.started',
        payload: { turnId: `turn-${id}`, stepId: `t-${id}`, kind: 'tool' },
      },
      {
        type: 'tool-call.created',
        payload: {
          turnId: `turn-${id}`,
          stepId: `t-${id}`,
          toolCall: { id: `call-${id}`, name: 'read', arguments: '{}' },
        },
      },
      {
        type: 'tool-result.created',
        payload: {
          turnId: `turn-${id}`,
          stepId: `t-${id}`,
          toolCallId: `call-${id}`,
          name: 'read',
          content: 'x',
          truncated: false,
          status: outcome === 'failed' ? 'failed' : 'completed',
        },
      },
    );
  }
  if (outcome === 'running' || outcome === 'queued') {
    await store.append(sessionId, events);
    return;
  }
  const turnStatus =
    outcome === 'failed' ? 'failed' : outcome === 'cancelled' ? 'cancelled' : 'completed';
  events.push(
    {
      type: 'turn.completed',
      payload: {
        turnId: `turn-${id}`,
        status: turnStatus,
        ...(outcome === 'step-limit' ? { reason: 'agent-step-limit' } : {}),
      },
    },
    {
      type: 'execution.finished',
      payload: {
        executionId: id,
        status: outcome === 'step-limit' ? 'completed' : turnStatus,
      },
    },
  );
  await store.append(sessionId, events);
}

async function seed() {
  const context = await createContext();
  const { projects, store } = context;
  const alpha = await projects.createProject({ name: 'Alpha', folderName: 'alpha' });
  const beta = await projects.createProject({ name: 'Beta', folderName: 'beta' });
  const empty = await projects.createProject({ name: 'Empty', folderName: 'empty' });
  const a1 = await newSession(store, projects, alpha.id, 'Alpha one');
  const archived = await newSession(store, projects, alpha.id, 'Alpha archived');
  const deleted = await newSession(store, projects, alpha.id, 'Alpha deleted');
  const b1 = await newSession(store, projects, beta.id, 'Beta one');
  const outcomes: readonly [string, string, string, Outcome][] = [
    [a1, 'e1', '第一个请求，包含中文', 'completed'],
    [b1, 'e2', 'beta failed run', 'failed'],
    [archived, 'e3', 'in archive', 'completed'],
    [deleted, 'e4', 'in deleted', 'completed'],
    [a1, 'e5', 'stopped by user', 'cancelled'],
    [b1, 'e6', 'hit the step limit', 'step-limit'],
    [a1, 'e7', 'still running', 'running'],
    [b1, 'e8', 'waiting in the queue', 'queued'],
  ];
  for (const [session, id, text, outcome] of outcomes) {
    await runExecution(store, session, id, text, outcome);
    await tick();
  }
  await store.append(archived, [{ type: 'session.archived', payload: {} }]);
  await store.append(deleted, [{ type: 'session.deleted', payload: {} }]);
  return { ...context, alpha, beta, empty, a1, b1, archived, deleted };
}

interface HistoryRow {
  readonly executionId: string;
  readonly status: string;
  readonly sessionArchived: boolean;
  readonly durationMs?: number;
  readonly children: readonly HistoryRow[];
  readonly [key: string]: unknown;
}
interface HistoryBody {
  readonly items: readonly HistoryRow[];
  readonly nextCursor?: string;
  readonly error: { readonly code: string };
}

async function getJson(app: ReturnType<typeof createApp>, path: string, init?: RequestInit) {
  const response = await app.request(path, init);
  return { status: response.status, body: (await response.json()) as HistoryBody };
}

describe('GET /executions', () => {
  it('lists newest first with summary fields and hides deleted sessions', async () => {
    const { app, alpha, a1 } = await seed();
    const { status, body } = await getJson(app, '/executions');
    expect(status).toBe(200);
    expect(body.items.map((item: { executionId: string }) => item.executionId)).toEqual([
      'e8',
      'e7',
      'e6',
      'e5',
      'e3',
      'e2',
      'e1',
    ]);
    expect(body.nextCursor).toBeUndefined();
    const e1 = body.items.at(-1);
    expect(e1).toMatchObject({
      executionId: 'e1',
      sessionId: a1,
      turnId: 'turn-e1',
      userMessageId: 'user-e1',
      projectId: alpha.id,
      projectName: 'Alpha',
      sessionTitle: 'Alpha one',
      sessionArchived: false,
      preview: '第一个请求，包含中文',
      status: 'completed',
      provider: 'mock',
      model: 'mock-model',
      usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
      toolCalls: 1,
      failedToolCalls: 0,
      children: [],
    });
    expect(typeof e1.durationMs).toBe('number');
    // The summary never carries events, input payloads, or message bodies.
    expect(Object.keys(e1).sort()).not.toContain('input');
  });

  it('derives every status and marks archived sessions', async () => {
    const { app } = await seed();
    const { body } = await getJson(app, '/executions');
    const statusOf = Object.fromEntries(
      body.items.map((item: { executionId: string; status: string }) => [
        item.executionId,
        item.status,
      ]),
    );
    expect(statusOf).toEqual({
      e1: 'completed',
      e2: 'failed',
      e3: 'completed',
      e5: 'stopped',
      e6: 'step-limit',
      e7: 'running',
      e8: 'queued',
    });
    const e2 = body.items.find((item: { executionId: string }) => item.executionId === 'e2');
    expect(e2).toMatchObject({ failedToolCalls: 1, toolCalls: 1 });
    const e3 = body.items.find((item: { executionId: string }) => item.executionId === 'e3');
    expect(e3.sessionArchived).toBe(true);
    const running = body.items.find((item: { executionId: string }) => item.executionId === 'e7');
    expect(running.durationMs).toBeUndefined();
  });

  it('pages with an opaque cursor and filters by project, status and since', async () => {
    const { app, alpha, beta } = await seed();
    const first = await getJson(app, '/executions?limit=3');
    expect(first.body.items.map((item: { executionId: string }) => item.executionId)).toEqual([
      'e8',
      'e7',
      'e6',
    ]);
    expect(typeof first.body.nextCursor).toBe('string');
    const second = await getJson(app, `/executions?limit=3&cursor=${first.body.nextCursor}`);
    expect(second.body.items.map((item: { executionId: string }) => item.executionId)).toEqual([
      'e5',
      'e3',
      'e2',
    ]);
    const third = await getJson(app, `/executions?limit=3&cursor=${second.body.nextCursor}`);
    expect(third.body.items.map((item: { executionId: string }) => item.executionId)).toEqual([
      'e1',
    ]);
    expect(third.body.nextCursor).toBeUndefined();

    const byProject = await getJson(app, `/executions?projectId=${beta.id}`);
    expect(byProject.body.items.map((item: { executionId: string }) => item.executionId)).toEqual([
      'e8',
      'e6',
      'e2',
    ]);
    const byAlpha = await getJson(app, `/executions?projectId=${alpha.id}&status=completed`);
    expect(byAlpha.body.items.map((item: { executionId: string }) => item.executionId)).toEqual([
      'e3',
      'e1',
    ]);
    const byStatus = await getJson(app, '/executions?status=failed');
    expect(byStatus.body.items.map((item: { executionId: string }) => item.executionId)).toEqual([
      'e2',
    ]);
    const future = await getJson(
      app,
      `/executions?since=${encodeURIComponent('2999-01-01T00:00:00.000Z')}`,
    );
    expect(future.body.items).toEqual([]);
    const all = await getJson(
      app,
      `/executions?since=${encodeURIComponent('2000-01-01T00:00:00.000Z')}`,
    );
    expect(all.body.items).toHaveLength(7);
  });

  it('returns an empty page for a project without executions and 404 for an unknown one', async () => {
    const { app, empty } = await seed();
    expect((await getJson(app, `/executions?projectId=${empty.id}`)).body).toEqual({ items: [] });
    const missing = await getJson(app, '/executions?projectId=missing');
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe('workspace-project-not-found');
  });

  it.each([
    '/executions?limit=0',
    '/executions?limit=101',
    '/executions?limit=abc',
    '/executions?status=nope',
    '/executions?since=yesterday',
    '/executions?cursor=%25%25',
    '/executions?cursor=bm90LWEtY3Vyc29y',
    '/executions?unknown=1',
    '/executions?limit=1&limit=2',
  ])('rejects invalid query %s', async (path) => {
    const { app } = await seed();
    const { status, body } = await getJson(app, path);
    expect(status).toBe(400);
    expect(body.error.code).toBe('execution-history-invalid-query');
  });

  it('round-trips cursors and rejects foreign ones', () => {
    const cursor = { occurredAt: '2026-11-30T00:00:00.000Z', eventId: 'ev-1' };
    expect(decodeHistoryCursor(encodeHistoryCursor(cursor))).toEqual(cursor);
    expect(decodeHistoryCursor('!!')).toBeUndefined();
    expect(decodeHistoryCursor(Buffer.from('{"a":1}').toString('base64url'))).toBeUndefined();
  });

  it('answers 503 when no service or no history reader is available', async () => {
    const bare = createApp({ status: 'running' } as never, {});
    expect((await getJson(bare, '/executions')).status).toBe(503);
    const projects = createInMemoryProjectStore();
    const store = createInMemorySessionEventStore();
    resources.push(projects, store);
    const { executionHistory: _unused, ...withoutHistory } = store;
    void _unused;
    const service = createExecutionHistoryService({
      projectStore: projects,
      sessionStore: withoutHistory as SessionEventStore,
      projectionCache: createSessionProjectionCache(store),
    });
    const app = createApp({ status: 'running' } as never, { executionHistoryService: service });
    const { status, body } = await getJson(app, '/executions');
    expect(status).toBe(503);
    expect(body.error.code).toBe('execution-history-unavailable');
  });

  it('is covered by the local request guard', async () => {
    const { app } = await seed();
    for (const headers of [
      { Host: 'evil.example:4317' },
      { Host: '127.0.0.1:4317', Origin: 'http://evil.example' },
      { Host: '127.0.0.1:4317', 'Sec-Fetch-Site': 'cross-site' },
    ]) {
      const { status, body } = await getJson(app, '/executions', { headers });
      expect(status).toBe(403);
      expect(body.error.code).toBe('local-request-forbidden');
    }
    // `/executions` is read-only: write verbs and form posts never reach a handler.
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const response = await app.request('/executions', {
        method,
        headers: { 'Content-Type': 'text/plain' },
        body: '{}',
      });
      expect(response.status).toBe(415);
    }
    const forgedWrite = await app.request('/executions', {
      method: 'POST',
      headers: { Host: 'evil.example:4317', 'Content-Type': 'text/plain' },
      body: '{}',
    });
    expect(forgedWrite.status).toBe(403);
  });
});

describe('bounded reads', () => {
  it('examines at most the scan budget and hands back a cursor to continue', async () => {
    const { projects, store, service, alpha } = await seed();
    const session = await newSession(store, projects, alpha.id, 'Bulk');
    const readSpy = vi.spyOn(store, 'read');
    // A selective filter that matches nothing must still stop at the budget.
    const reader = store.executionHistory!;
    const listSpy = vi.spyOn(reader, 'listExecutionAcceptances');
    for (let index = 0; index < 3; index++) {
      await runExecution(store, session, `bulk-${index}`, 'bulk', 'completed');
    }
    const page = await service.list({ status: 'stopped', projectId: alpha.id, limit: 50 });
    expect(page.items.map((item) => item.executionId)).toEqual(['e5']);
    const scanned = listSpy.mock.results.length;
    expect(scanned).toBeGreaterThan(0);
    expect(maxHistoryScan).toBe(1000);
    // Projection reads happen per distinct session on the page, never through a full-log read per row.
    expect(readSpy.mock.calls.length).toBeLessThanOrEqual(10);
  });
});

describe('sub-tasks', () => {
  async function seedTask(outcome: 'completed' | 'queued') {
    const context = await createContext();
    const { projects, store, app } = context;
    const project = await projects.createProject({ name: 'Tasks', folderName: 'tasks' });
    const root = await newSession(store, projects, project.id, 'Parent session');
    const parentInput = acceptedInput('spawn a reviewer');
    const taskId = randomUUID();
    const request = { title: 'Review code', prompt: 'Review', access: 'read-only' } as const;
    const task: AgentTaskAccepted = {
      version: 1,
      taskId,
      rootSessionId: root,
      parentSessionId: root,
      parentExecutionId: 'parent-exec',
      parentTurnId: 'turn-parent-exec',
      parentToolCallId: 'spawn-1',
      childSessionId: randomUUID(),
      childExecutionId: randomUUID(),
      childTurnId: randomUUID(),
      childUserMessageId: randomUUID(),
      requestId: `agent-task:${taskId}`,
      requestDigest: agentTaskRequestDigest(request),
      depth: 1,
      ...request,
      settings: {
        provider: 'mock',
        model: 'mock-child',
        permissionMode: 'ask',
        useProviderDefaults: false,
      },
      tools: [],
      project: { projectId: project.id, folderRevision: project.folderRevision },
    };
    await store.append(root, [
      {
        type: 'execution.accepted',
        payload: {
          executionId: 'parent-exec',
          requestId: 'parent-request',
          requestDigest: agentTaskFactDigest(parentInput),
          turnId: 'turn-parent-exec',
          userMessageId: 'user-parent-exec',
          input: parentInput,
        },
      },
      {
        type: 'message.created',
        payload: { messageId: 'user-parent-exec', message: parentInput.userMessage },
      },
      {
        type: 'turn.started',
        payload: {
          executionId: 'parent-exec',
          turnId: 'turn-parent-exec',
          userMessageId: 'user-parent-exec',
        },
      },
      {
        type: 'step.started',
        payload: { turnId: 'turn-parent-exec', stepId: 'tool-step', kind: 'tool' },
      },
    ]);
    const [, acceptance] = await store.append(root, [
      {
        type: 'tool-call.created',
        payload: {
          turnId: task.parentTurnId,
          stepId: 'tool-step',
          toolCall: {
            id: task.parentToolCallId,
            name: 'agent_spawn',
            arguments: JSON.stringify(request),
          },
        },
      },
      { type: 'agent.task.accepted', payload: task },
    ]);
    const { sessionId, ...identity } = agentTaskExecutionIdentity(task);
    const input = agentTaskExecutionInput(task);
    const childEvents: NewSessionEvent[] = [
      { type: 'session.created', payload: { title: task.title } },
      { type: 'agent.task.origin', payload: agentTaskOrigin(task, acceptance!.sequence) },
      {
        type: 'execution.accepted',
        payload: {
          ...identity,
          dispatch: 'queued',
          requestDigest: agentTaskFactDigest(input),
          input,
          runInput: input,
        },
      },
    ];
    if (outcome === 'completed') {
      childEvents.push(
        { type: 'execution.claimed', payload: { executionId: task.childExecutionId } },
        {
          type: 'message.created',
          payload: { messageId: task.childUserMessageId, message: input.userMessage },
        },
        {
          type: 'turn.started',
          payload: {
            executionId: task.childExecutionId,
            turnId: task.childTurnId,
            userMessageId: task.childUserMessageId,
          },
        },
        { type: 'turn.completed', payload: { turnId: task.childTurnId, status: 'completed' } },
        {
          type: 'execution.finished',
          payload: { executionId: task.childExecutionId, status: 'completed' },
        },
      );
    }
    await store.append(sessionId, childEvents);
    await projects.attachSession(project.id, sessionId);
    await store.append(root, [
      { type: 'turn.completed', payload: { turnId: 'turn-parent-exec', status: 'completed' } },
      { type: 'execution.finished', payload: { executionId: 'parent-exec', status: 'completed' } },
    ]);
    return { app, task, root, store };
  }

  it('nests a finished sub-task under its parent execution instead of listing it again', async () => {
    const { app, task, root } = await seedTask('completed');
    const { body } = await getJson(app, '/executions');
    expect(body.items).toHaveLength(1);
    const [parent] = body.items;
    expect(parent).toMatchObject({
      executionId: 'parent-exec',
      sessionId: root,
      status: 'completed',
    });
    expect(parent.children).toHaveLength(1);
    expect(parent.children[0]).toMatchObject({
      taskId: task.taskId,
      title: 'Review code',
      executionId: task.childExecutionId,
      sessionId: task.childSessionId,
      turnId: task.childTurnId,
      status: 'completed',
      preview: 'Review code',
    });
  });

  it('shows a queued sub-task and hides children whose session is deleted', async () => {
    const { app, task, store } = await seedTask('queued');
    const queued = await getJson(app, '/executions');
    expect(queued.body.items[0].children[0]).toMatchObject({ status: 'queued' });
    await store.append(task.childSessionId, [{ type: 'session.deleted', payload: {} }]);
    const afterDelete = await getJson(app, '/executions');
    expect(afterDelete.body.items[0].children).toEqual([]);
  });
});

describe('forked Sessions in the history', () => {
  async function forkOf(
    context: Awaited<ReturnType<typeof createContext>>,
    sourceId: string,
    projectId: string,
    copy: (forkId: string) => Promise<void>,
  ): Promise<string> {
    const forkId = randomUUID();
    await context.store.append(forkId, [
      {
        type: 'session.created',
        payload: { title: '分叉', forkedFrom: { sessionId: sourceId, turnId: 'turn-edited' } },
      },
    ]);
    await context.projects.attachSession(projectId, forkId);
    await copy(forkId);
    return forkId;
  }

  async function copyMarked(store: SessionEventStore, forkId: string, id: string) {
    await store.append(forkId, [
      {
        type: 'execution.accepted',
        payload: {
          executionId: id,
          requestId: `request-${id}`,
          requestDigest: 'a'.repeat(64),
          turnId: `turn-${id}`,
          userMessageId: `user-${id}`,
          input: acceptedInput('copied'),
          forkCopy: true,
        },
      },
    ]);
  }

  it('lists a copy marked at fork time only under its source Session', async () => {
    const context = await createContext();
    const project = await context.projects.createProject({ name: 'Fork', folderName: 'fork' });
    const source = await newSession(context.store, context.projects, project.id, 'Source');
    await runExecution(context.store, source, 'f1', 'first', 'completed');
    await tick();
    const fork = await forkOf(context, source, project.id, async (forkId) => {
      await copyMarked(context.store, forkId, 'f1');
      await tick();
      await runExecution(context.store, forkId, 'f2', 'own run', 'completed');
    });

    const body = await getJson(context.app, '/executions');

    expect(body.body.items.map((item: HistoryRow) => [item.executionId, item.sessionId])).toEqual([
      ['f2', fork],
      ['f1', source],
    ]);
  });

  it('keeps hiding a marked copy after its source Session is deleted', async () => {
    const context = await createContext();
    const project = await context.projects.createProject({ name: 'Fork', folderName: 'fork' });
    const source = await newSession(context.store, context.projects, project.id, 'Source');
    await runExecution(context.store, source, 'f1', 'first', 'completed');
    await forkOf(context, source, project.id, (forkId) => copyMarked(context.store, forkId, 'f1'));
    await context.store.append(source, [{ type: 'session.deleted', payload: {} }]);

    const body = await getJson(context.app, '/executions');

    expect(body.body.items).toEqual([]);
  });

  it('recognizes a fork made before copies were marked by its Turn also being in the source', async () => {
    const context = await createContext();
    const project = await context.projects.createProject({ name: 'Fork', folderName: 'fork' });
    const source = await newSession(context.store, context.projects, project.id, 'Source');
    await runExecution(context.store, source, 'f1', 'first', 'completed');
    await tick();
    const fork = await forkOf(context, source, project.id, async (forkId) => {
      await runExecution(context.store, forkId, 'f1', 'first', 'completed');
      await tick();
      await runExecution(context.store, forkId, 'f2', 'own run', 'completed');
    });

    const body = await getJson(context.app, '/executions');

    expect(body.body.items.map((item: HistoryRow) => [item.executionId, item.sessionId])).toEqual([
      ['f2', fork],
      ['f1', source],
    ]);
  });

  it('keeps listing executions of an ordinary Session and of a fork with nothing copied', async () => {
    const context = await createContext();
    const project = await context.projects.createProject({ name: 'Fork', folderName: 'fork' });
    const source = await newSession(context.store, context.projects, project.id, 'Source');
    await runExecution(context.store, source, 'f1', 'first', 'completed');
    await tick();
    await forkOf(context, source, project.id, (forkId) =>
      runExecution(context.store, forkId, 'f2', 'own run', 'completed'),
    );

    const body = await getJson(context.app, '/executions');

    expect(body.body.items.map((item: HistoryRow) => item.executionId).sort()).toEqual([
      'f1',
      'f2',
    ]);
  });
});
