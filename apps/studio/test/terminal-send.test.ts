import { describe, expect, it } from 'vitest';

import {
  appendToDraft,
  formatTerminalSelection,
  TERMINAL_SEND_LIMIT,
} from '../src/features/panel/terminal-send.js';

describe('formatTerminalSelection', () => {
  it('writes a source line and a text code block', () => {
    expect(formatTerminalSelection('echo hello\nhello', '/p')).toBe(
      '终端输出（/p）：\n```text\necho hello\nhello\n```',
    );
  });

  it('omits the cwd when there is none', () => {
    expect(formatTerminalSelection('a', undefined)).toBe('终端输出：\n```text\na\n```');
  });

  it('strips trailing spaces and normalizes line endings', () => {
    expect(formatTerminalSelection('a  \r\nb\t\rc', '/p')).toContain('```text\na\nb\nc\n```');
  });

  it('returns undefined for empty or blank selections', () => {
    expect(formatTerminalSelection('', '/p')).toBeUndefined();
    expect(formatTerminalSelection('  \n \n', '/p')).toBeUndefined();
  });

  it('uses a longer fence when the selection contains backticks', () => {
    const result = formatTerminalSelection('```js\nx\n```', '/p') ?? '';
    expect(result).toContain('````text\n```js\nx\n```\n````');
  });

  it('keeps only the last 16,000 characters and notes the truncation', () => {
    const head = 'h'.repeat(100);
    const tail = 't'.repeat(TERMINAL_SEND_LIMIT);
    const result = formatTerminalSelection(head + tail, '/p') ?? '';
    expect(result).toContain('已截断，仅保留最后 16,000 个字符');
    expect(result).toContain(tail);
    expect(result).not.toContain('h');
    expect(result.indexOf('已截断')).toBeLessThan(result.indexOf('```text'));
  });

  it('does not note truncation at exactly the limit', () => {
    const result = formatTerminalSelection('x'.repeat(TERMINAL_SEND_LIMIT), '/p') ?? '';
    expect(result).not.toContain('已截断');
  });
});

describe('appendToDraft', () => {
  it('uses the block alone for an empty draft', () => {
    expect(appendToDraft('', 'B')).toBe('B');
  });

  it('keeps the existing draft and separates with a blank line', () => {
    expect(appendToDraft('请看看', 'B')).toBe('请看看\n\nB');
    expect(appendToDraft('请看看\n\n', 'B')).toBe('请看看\n\nB');
  });
});
