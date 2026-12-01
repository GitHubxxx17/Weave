// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { AgentPicker } from '../src/features/agents/agent-picker.js';
import { defaultAgentId, defaultAgentLabel } from '../src/features/agents/agent-types.js';

describe('AgentPicker 窄宽度', () => {
  it('按钮带完整名称的 title，名称被省略号截断时仍可悬停查看', () => {
    render(
      <AgentPicker
        agents={[]}
        selectedId={defaultAgentId}
        open={false}
        onToggle={() => undefined}
        onSelect={() => undefined}
      />,
    );
    const button = screen.getByRole('button', { name: `Agent：${defaultAgentLabel}` });
    expect(button.getAttribute('title')).toBe(defaultAgentLabel);
  });
});
