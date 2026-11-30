// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSessionAgent } from '../src/features/agents/use-session-agent.js';

const reviewer = {
  id: 'reviewer',
  displayName: '审查员',
  description: '',
  prompt: '',
  source: 'user',
  digest: 'a'.repeat(64),
};

describe('useSessionAgent', () => {
  const requests: { url: string; init?: RequestInit }[] = [];
  beforeEach(() => {
    localStorage.clear();
    requests.length = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        requests.push({ url, ...(init === undefined ? {} : { init }) });
        if (init?.method === 'PUT') return new Response('{}', { status: 200 });
        return new Response(JSON.stringify({ agents: [reviewer], invalid: [] }), { status: 200 });
      }),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it('uses the Session choice, falls back to the default for unknown ids and records switches', async () => {
    const { result, rerender } = renderHook((props) => useSessionAgent(props), {
      initialProps: {
        projectId: 'p1',
        sessionId: 's1',
        sessionAgentId: 'reviewer',
        sessionKnown: true,
      } as {
        projectId: string;
        sessionId: string;
        sessionAgentId: string | undefined;
        sessionKnown: boolean;
      },
    });
    await waitFor(() => expect(result.current.agents).toHaveLength(1));
    expect(requests[0]?.url).toContain('/agents?projectId=p1');
    expect(result.current.selectedId).toBe('reviewer');

    rerender({ projectId: 'p1', sessionId: 's2', sessionAgentId: 'deleted', sessionKnown: true });
    expect(result.current.selectedId).toBe('weave');

    act(() => result.current.select('reviewer'));
    expect(result.current.selectedId).toBe('reviewer');
    await waitFor(() =>
      expect(requests.some((request) => request.init?.method === 'PUT')).toBe(true),
    );
    const put = requests.find((request) => request.init?.method === 'PUT')!;
    expect(put.url).toContain('/sessions/s2/agent');
    expect(JSON.parse(String(put.init?.body))).toEqual({ agentId: 'reviewer' });
  });

  it('starts a draft without a Session at the Agent chosen last', async () => {
    localStorage.setItem('weave.studio.lastAgent.v1', 'reviewer');
    const { result } = renderHook(() =>
      useSessionAgent({
        projectId: 'p1',
        sessionId: '',
        sessionAgentId: undefined,
        sessionKnown: false,
      }),
    );
    await waitFor(() => expect(result.current.selectedId).toBe('reviewer'));
    act(() => result.current.select('weave'));
    expect(result.current.selectedId).toBe('weave');
    expect(requests.some((request) => request.init?.method === 'PUT')).toBe(false);
    expect(localStorage.getItem('weave.studio.lastAgent.v1')).toBe('weave');
  });
});
