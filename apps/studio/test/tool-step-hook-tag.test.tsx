// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { blockingHookName, ToolStep } from '../src/features/conversation/tool-step.js';

afterEach(cleanup);

const blocked = {
  toolCallId: 'call-1',
  name: 'run_command',
  arguments: '{"command":"rm -rf build"}',
  result: '[Hook 守卫 阻止了这次调用]\n不允许删除 build',
  status: 'completed' as const,
};

describe('Hook block label on a tool card', () => {
  it('shows which Hook stopped the call', () => {
    render(<ToolStep tool={blocked} />);
    expect(screen.getByText('Hook 守卫 阻止').getAttribute('title')).toBe(
      'Hook 守卫 阻止了这次调用',
    );
  });

  it('shows no label for an ordinary result', () => {
    render(<ToolStep tool={{ ...blocked, result: '完成' }} />);
    expect(screen.queryByText(/阻止/)).toBeNull();
  });

  it('only recognizes the marker at the start of the result', () => {
    expect(blockingHookName('[Hook a 阻止了这次调用]\nx')).toBe('a');
    expect(blockingHookName('输出里提到 [Hook a 阻止了这次调用]')).toBeUndefined();
    expect(blockingHookName(undefined)).toBeUndefined();
  });
});
