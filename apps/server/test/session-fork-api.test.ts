import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentExecutionError, createRuntime } from '@weave/runtime';
import { createApp } from '../src/app.js';
import { SessionServiceError } from '../src/session-service.js';

const close: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(close.splice(0).map((fn) => fn()));
});

const headers = { Host: 'localhost', 'Content-Type': 'application/json' };
const body = {
  requestId: 'r1',
  turnId: 't1',
  message: { role: 'user', content: [{ type: 'text', text: 'edited' }] },
};
const detail = { id: 'forked', title: 'x（分叉）' };
const request = { provider: 'mock', model: 'm', permissionMode: 'ask', useProviderDefaults: false };
const receipt = { executionId: 'e1', sessionId: 'forked' };

async function fixture() {
  const runtime = createRuntime();
  await runtime.start();
  close.push(() => runtime.stop());
  const sessionService = {
    fork: vi.fn(
      async (_source: string, _request: unknown, admit: (c: unknown) => Promise<unknown>) => {
        const created = { detail, projectId: 'p', request };
        return { ...created, admitted: await admit(created) };
      },
    ),
    delete: vi.fn(async () => detail),
  };
  const agentExecutionService = { launch: vi.fn(async () => receipt) };
  const app = createApp(runtime, { sessionService, agentExecutionService } as never);
  const post = (payload: unknown, extra: Record<string, string> = {}, path = '/sessions/s1/fork') =>
    app.request(path, {
      method: 'POST',
      headers: { ...headers, ...extra },
      body: typeof payload === 'string' ? payload : JSON.stringify(payload),
    });
  return { post, sessionService, agentExecutionService };
}

describe('POST /sessions/:sessionId/fork', () => {
  it('copies, then launches the edited message with the forked turn settings', async () => {
    const { post, sessionService, agentExecutionService } = await fixture();
    const response = await post(body);
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ session: detail, execution: receipt });
    expect(sessionService.fork.mock.calls[0]?.slice(0, 2)).toEqual([
      's1',
      { turnId: 't1', requestId: 'r1' },
    ]);
    expect(agentExecutionService.launch).toHaveBeenCalledWith('forked', {
      requestId: 'r1',
      input: { ...request, userMessage: body.message },
    });
  });

  it('rejects untrusted writes before reaching the services', async () => {
    const { post, sessionService } = await fixture();
    for (const extra of [
      { Host: 'evil.test' },
      { Origin: 'https://evil.test' },
      { 'Sec-Fetch-Site': 'cross-site' },
      { 'Content-Type': 'text/plain' },
    ]) {
      const response = await post(body, extra);
      expect([403, 415]).toContain(response.status);
    }
    expect(sessionService.fork).not.toHaveBeenCalled();
  });

  it('rejects malformed JSON, unknown fields, empty messages and queries', async () => {
    const { post, sessionService } = await fixture();
    for (const payload of [
      '{',
      { ...body, extra: 1 },
      { ...body, message: { role: 'user', content: [] } },
      { ...body, message: { role: 'assistant', content: [{ type: 'text', text: 'x' }] } },
      { requestId: 'r', turnId: 't' },
    ])
      expect((await post(payload)).status).toBe(400);
    expect((await post(body, {}, '/sessions/s1/fork?x=1')).status).toBe(400);
    expect(sessionService.fork).not.toHaveBeenCalled();
  });

  it.each([
    ['session-not-found', 404],
    ['session-fork-turn-not-found', 404],
    ['session-deleted', 410],
    ['session-fork-turn-incomplete', 409],
    ['session-fork-history-unfinished', 409],
    ['session-fork-task-session', 409],
    ['session-fork-conflict', 409],
    ['session-fork-settings-unavailable', 422],
    ['session-fork-history-invalid', 422],
  ] as const)('maps %s to HTTP %s', async (code, status) => {
    const { post, sessionService } = await fixture();
    sessionService.fork.mockRejectedValueOnce(new SessionServiceError(code, 'refused'));
    const response = await post(body);
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error: { code, message: 'refused' } });
  });

  it('discards the new Session when admission is refused outright, but keeps it when uncertain', async () => {
    const { post, sessionService, agentExecutionService } = await fixture();
    agentExecutionService.launch.mockRejectedValueOnce(
      new AgentExecutionError('execution-invalid-input', 'bad'),
    );
    expect((await post(body)).status).toBe(400);
    expect(sessionService.delete).toHaveBeenCalledWith('forked');
    sessionService.delete.mockClear();
    agentExecutionService.launch.mockRejectedValueOnce(
      new AgentExecutionError('execution-admission-uncertain', 'unknown'),
    );
    expect((await post(body)).status).toBe(503);
    expect(sessionService.delete).not.toHaveBeenCalled();
  });
});
