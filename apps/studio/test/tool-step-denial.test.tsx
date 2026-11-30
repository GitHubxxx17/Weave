// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { denialText, ToolStep } from '../src/features/conversation/tool-step.js';

afterEach(cleanup);

const refused = {
  toolCallId: 'call-1',
  name: 'write_file',
  arguments: '{"path":"a.txt"}',
  result:
    'Tool "write_file" failed (tool-not-permitted). 当前 Agent「只读审查员」不允许使用工具 write_file',
  status: 'failed' as const,
};

describe('tool-not-permitted explanation on a tool card', () => {
  it('names the Agent whose whitelist refused the tool', () => {
    expect(
      denialText({ reason: 'agent-allowlist', agentId: 'reviewer', agentName: '只读审查员' }),
    ).toBe('当前 Agent「只读审查员」不允许使用这个工具');
  });

  it('falls back to the Agent id, then to a generic phrase', () => {
    expect(denialText({ reason: 'agent-allowlist', agentId: 'reviewer' })).toContain(
      '「reviewer」',
    );
    expect(denialText({ reason: 'agent-allowlist' })).toBe('当前 Agent不允许使用这个工具');
  });

  it('explains task scope and run authority differently', () => {
    expect(denialText({ reason: 'task-scope', agentName: '审查员' })).toContain('权限交集');
    expect(denialText({ reason: 'run-authority' })).toBe('这个工具不在本次运行的授权范围内');
  });

  it('shows the explanation in the expanded card', () => {
    render(
      <ToolStep
        tool={{ ...refused, denial: { reason: 'agent-allowlist', agentName: '只读审查员' } }}
        defaultOpen
      />,
    );
    expect(screen.getByRole('note').textContent).toBe('当前 Agent「只读审查员」不允许使用这个工具');
    expect(screen.getByText('已拦截')).toBeTruthy();
  });

  it('shows no explanation for an ordinary failure', () => {
    render(<ToolStep tool={refused} defaultOpen />);
    expect(screen.queryByRole('note')).toBeNull();
  });
});
