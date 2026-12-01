// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { projectConversationView } from '../src/features/conversation/conversation-model.js';
import { ConversationTranscript } from '../src/features/conversation/conversation-transcript.js';
import {
  conversationTranscript,
  reasoningParagraphs,
  toolSummary,
} from '../src/features/conversation/conversation-transcript-model.js';

beforeEach(() => localStorage.clear());
afterEach(cleanup);

const snapshot = projectConversationView({
  sessionId: 'session',
  detailKnown: true,
  turns: [],
  messages: [
    {
      id: 'u1',
      role: 'user',
      text: '读一下 README',
      reasoning: '',
      tools: [],
      occurredAt: '2026-11-30T02:21:00Z',
    },
    {
      id: 'a1',
      turnId: 't1',
      role: 'assistant',
      text: '好的。\n```ts\nconst a = 1;\n```',
      reasoning: 'I will read it in parallel.Let me start.',
      tools: [
        {
          toolCallId: 'c1',
          name: 'read_file',
          arguments: '{"path":"README.md"}',
          result: 'FULL RESULT BODY',
          status: 'completed' as const,
        },
        {
          toolCallId: 'c2',
          name: 'shell',
          arguments: '{"command":"ls -la"}',
          result: 'boom',
          status: 'failed' as const,
        },
      ],
      occurredAt: '2026-11-30T02:22:00Z',
    },
  ],
} as never);

describe('transcript format', () => {
  it('summarises a tool call by its most telling argument', () => {
    expect(toolSummary({ name: 'read_file', arguments: '{"path":"README.md"}' })).toBe(
      '工具 read_file（README.md）',
    );
    expect(toolSummary({ name: 'search', arguments: '{"query":"foo","limit":3}' })).toBe(
      '工具 search（foo）',
    );
    expect(toolSummary({ name: 'noop', arguments: '{}' })).toBe('工具 noop');
  });
  it('splits reasoning that was concatenated without a separator', () => {
    expect(reasoningParagraphs('in parallel.Let me check')).toEqual([
      'in parallel.',
      'Let me check',
    ]);
    expect(reasoningParagraphs('Mr.smith')).toEqual(['Mr.smith']);
  });
  it('omits reasoning and tools by default', () => {
    const markdown = conversationTranscript(snapshot);
    expect(markdown).toMatch(/^## 你/);
    expect(markdown).toContain('## Weave Agent');
    expect(markdown).not.toContain('思考');
    expect(markdown).not.toContain('工具');
  });
  it('puts reasoning before the answer as a quote and lists tools after it', () => {
    const markdown = conversationTranscript(snapshot, { reasoning: true, tools: true });
    expect(markdown.indexOf('> 思考')).toBeLessThan(markdown.indexOf('好的。'));
    expect(markdown).toContain('> 思考\n>\n> I will read it in parallel.\n>\n> Let me start.');
    expect(markdown).toContain('- 工具 read_file（README.md）');
    expect(markdown).toContain('- 工具 shell（ls -la）（失败）');
    expect(markdown).not.toContain('FULL RESULT BODY');
  });
});

describe('ConversationTranscript view', () => {
  it('renders headings, code blocks and styled buttons without a textarea', () => {
    const { container } = render(<ConversationTranscript snapshot={snapshot} onClose={vi.fn()} />);
    expect(container.querySelector('textarea')).toBeNull();
    expect(screen.getByRole('heading', { name: /^你/ })).toBeTruthy();
    expect(container.querySelector('pre.transcript-code code')?.textContent).toBe('const a = 1;');
    for (const name of ['复制', '关闭']) {
      expect(screen.getByRole('button', { name }).className).toContain('secondary-button');
    }
    expect(screen.queryByText('思考')).toBeNull();
  });
  it('toggles reasoning and tools, remembers them and copies matching Markdown', () => {
    const writeText = vi.fn();
    Object.assign(navigator, { clipboard: { writeText } });
    const onClose = vi.fn();
    const view = render(<ConversationTranscript snapshot={snapshot} onClose={onClose} />);
    fireEvent.click(screen.getByLabelText('包含思考过程'));
    fireEvent.click(screen.getByLabelText('包含工具调用'));
    expect(screen.getByText('思考')).toBeTruthy();
    expect(screen.getByText('工具 read_file（README.md）')).toBeTruthy();
    expect(screen.getByText('失败')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '复制' }));
    expect(writeText).toHaveBeenCalledWith(
      conversationTranscript(snapshot, { reasoning: true, tools: true }),
    );
    view.unmount();
    render(<ConversationTranscript snapshot={snapshot} onClose={onClose} />);
    expect((screen.getByLabelText('包含思考过程') as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
