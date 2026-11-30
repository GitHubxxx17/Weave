import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { startServer } from '../src/main.js';
import { createTemporaryDatabaseFile } from './persistence-fixture.js';

const input = (text: string) => ({
  userMessage: { role: 'user' as const, content: [{ type: 'text' as const, text }] },
  provider: 'mock',
  model: 'test',
  permissionMode: 'ask' as const,
  reasoningEffort: 'high',
});

it('forks a finished turn into a new Session through the real composition', async () => {
  const database = createTemporaryDatabaseFile();
  const server = await startServer(0, { databaseFile: database.filename, environment: {} });
  const base = `http://127.0.0.1:${server.port}`;
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
  // Test helper: the responses are inspected field by field below.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const get = async (path: string) => (await fetch(`${base}${path}`)).json() as Promise<any>;
  const settle = async (sessionId: string, executionId: string) => {
    await expect
      .poll(async () => (await get(`/sessions/${sessionId}/executions/${executionId}`)).status)
      .toBe('completed');
  };
  try {
    const project = (await (
      await post('/projects', { name: 'Fork', folderName: 'fork' })
    ).json()) as {
      id: string;
    };
    const session = (await (await post(`/projects/${project.id}/sessions`, {})).json()) as {
      id: string;
    };
    await post(`/sessions/${session.id}`, {}).catch(() => undefined);
    await fetch(`${base}/sessions/${session.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Plan' }),
    });
    const launch = async (text: string) => {
      const response = await post(`/sessions/${session.id}/executions`, {
        requestId: randomUUID(),
        input: input(text),
      });
      const receipt = (await response.json()) as { executionId: string; turnId: string };
      await settle(session.id, receipt.executionId);
      return receipt;
    };
    const first = await launch('first question');
    const second = await launch('second question');
    const sourceBefore = await get(`/sessions/${session.id}`);

    const requestId = randomUUID();
    const body = {
      requestId,
      turnId: second.turnId,
      message: { role: 'user', content: [{ type: 'text', text: 'edited second' }] },
    };
    const response = await post(`/sessions/${session.id}/fork`, body);
    expect(response.status).toBe(201);
    const forked = (await response.json()) as {
      session: { id: string; title: string; forkedFrom: { sessionId: string; turnId: string } };
      execution: { executionId: string; turnId: string; sessionId: string };
    };
    expect(forked.session.id).not.toBe(session.id);
    expect(forked.session.title).toBe('Plan（分叉）');
    expect(forked.session.forkedFrom).toEqual({ sessionId: session.id, turnId: second.turnId });
    expect(forked.execution.sessionId).toBe(forked.session.id);
    await settle(forked.session.id, forked.execution.executionId);

    const detail = await get(`/sessions/${forked.session.id}`);
    expect(detail.forkedFrom).toEqual({ sessionId: session.id, turnId: second.turnId });
    const users = detail.messages
      .filter((message: { role: string }) => message.role === 'user')
      .map((message: { content: { text: string }[] }) => message.content[0]!.text);
    expect(users).toEqual(['first question', 'edited second']);
    expect(detail.turns).toHaveLength(2);
    expect(detail.turns[0].turnId).toBe(first.turnId);
    // Copied history keeps the time of the original messages and turn.
    const timeOf = (messages: { messageId: string; occurredAt: string; turnId?: string }[]) =>
      Object.fromEntries(
        messages.filter((m) => m.turnId === first.turnId).map((m) => [m.messageId, m.occurredAt]),
      );
    const originalTimes = timeOf(sourceBefore.messages);
    expect(Object.keys(originalTimes).length).toBeGreaterThan(1);
    expect(timeOf(detail.messages)).toEqual(originalTimes);
    expect(detail.turns[0].startedAt).toBe(sourceBefore.turns[0].startedAt);
    expect(detail.turns[0].completedAt).toBe(sourceBefore.turns[0].completedAt);
    expect(detail.turns[1].request).toMatchObject({
      provider: 'mock',
      model: 'test',
      permissionMode: 'ask',
      reasoningEffort: 'high',
    });
    // The source Session is unchanged.
    expect(await get(`/sessions/${session.id}`)).toEqual(sourceBefore);
    // The history lists each execution once: the fork shows only the one it started itself.
    const history = (await get(`/executions?projectId=${project.id}`)) as {
      items: { executionId: string; sessionId: string }[];
    };
    expect(history.items.map((item) => item.executionId).sort()).toEqual(
      [first.executionId, second.executionId, forked.execution.executionId].sort(),
    );
    expect(
      history.items
        .filter((item) => item.sessionId === forked.session.id)
        .map((i) => i.executionId),
    ).toEqual([forked.execution.executionId]);
    // A message copied into the fork is found in the source Session only.
    const copiedHits = (await get(
      `/search/sessions?q=${encodeURIComponent('first question')}`,
    )) as {
      results: { sessionId: string }[];
    };
    expect(copiedHits.results.map((item) => item.sessionId)).toEqual([session.id]);
    const ownHits = (await get(`/search/sessions?q=${encodeURIComponent('edited second')}`)) as {
      results: { sessionId: string }[];
    };
    expect(ownHits.results.map((item) => item.sessionId)).toEqual([forked.session.id]);
    // The new Session belongs to the same Project.
    const listed = (await get(`/projects/${project.id}/sessions`)) as {
      sessions: { id: string }[];
    };
    expect(listed.sessions.map((item) => item.id)).toContain(forked.session.id);

    // The same request id returns the same Session and execution.
    const replay = await post(`/sessions/${session.id}/fork`, body);
    expect(replay.status).toBe(201);
    const again = (await replay.json()) as typeof forked;
    expect(again.session.id).toBe(forked.session.id);
    expect(again.execution.executionId).toBe(forked.execution.executionId);

    // Errors.
    const error = async (path: string, payload: unknown, status: number, code: string) => {
      const result = await post(path, payload);
      expect(result.status).toBe(status);
      expect(((await result.json()) as { error: { code: string } }).error.code).toBe(code);
    };
    await error(
      `/sessions/${session.id}/fork`,
      { ...body, requestId: randomUUID(), turnId: 'nope' },
      404,
      'session-fork-turn-not-found',
    );
    await error(
      `/sessions/missing/fork`,
      { ...body, requestId: randomUUID() },
      404,
      'session-not-found',
    );
    await error(
      `/sessions/${session.id}/fork`,
      { requestId: randomUUID(), turnId: second.turnId },
      400,
      'execution-invalid-input',
    );
    await error(
      `/sessions/${session.id}/fork`,
      { ...body, requestId: randomUUID(), extra: true },
      400,
      'execution-invalid-input',
    );
    await error(
      `/sessions/${session.id}/fork`,
      { ...body, requestId: randomUUID(), message: { role: 'user', content: [] } },
      400,
      'execution-invalid-input',
    );
    // Same request id with a different turn is a conflict, not a silent reuse.
    await error(
      `/sessions/${session.id}/fork`,
      { ...body, turnId: first.turnId },
      409,
      'session-fork-conflict',
    );

    // Local admission guard: forged Host/Origin and simple-form content types are refused.
    for (const headers of [{ Origin: 'https://evil.test' }, { 'Sec-Fetch-Site': 'cross-site' }]) {
      const refused = await post(
        `/sessions/${session.id}/fork`,
        { ...body, requestId: randomUUID() },
        headers,
      );
      expect(refused.status).toBe(403);
    }
    const plain = await post(
      `/sessions/${session.id}/fork`,
      JSON.stringify({ ...body, requestId: randomUUID() }),
      {
        'Content-Type': 'text/plain',
      },
    );
    expect([403, 415]).toContain(plain.status);
    const sessionCount = (
      (await get(`/projects/${project.id}/sessions`)) as { sessions: unknown[] }
    ).sessions.length;
    expect(sessionCount).toBe(2);
  } finally {
    await server.stop();
    await database.cleanup();
  }
});
