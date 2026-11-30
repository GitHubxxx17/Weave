// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { agentRuntimeEventSchema } from '../src/features/agent/agent-types.js';
import { createLiveTurnProjector } from '../src/features/agent/live-turn-projector.js';
import type { AgentExecutionSnapshot } from '../src/features/agent/agent-execution-types.js';
import {
  conversationRows,
  projectConversation,
} from '../src/features/conversation/conversation-model.js';
import { ConversationRow } from '../src/features/conversation/conversation-row.js';
import { createConversationUiState } from '../src/features/conversation/conversation-ui-state.js';
import { createTurnFileReviewStore } from '../src/features/file-undo/turn-file-review-store.js';
import { ContextPanel } from '../src/features/panel/context-panel.js';
import type { PanelContext } from '../src/features/panel/panel-data.js';
import { UsagePanel } from '../src/features/panel/usage-panel.js';
import {
  sessionDetailSchema,
  type SessionCompaction,
  type SessionDetail,
} from '../src/features/workspace/workspace-types.js';

afterEach(cleanup);

const compaction: SessionCompaction = {
  compactionId: 'c1',
  sequence: 9,
  occurredAt: '2026-11-30T08:30:00.000Z',
  trigger: 'auto',
  summary: '用户在修复登录问题；已读 src/login.ts。',
  coveredThroughMessageId: 'a1',
  coveredThroughSequence: 3,
  provider: 'mock',
  model: 'mock-model',
  tokensBefore: 91_000,
  tokensAfter: 12_400,
  usage: { inputTokens: 700, outputTokens: 40 },
};

function detail(compactions: readonly SessionCompaction[]): SessionDetail {
  const at = (n: number) => `2026-11-30T08:00:0${n}.000Z`;
  return {
    id: 's1',
    title: 't',
    lastSequence: 9,
    compactions: [...compactions],
    turns: [],
    messages: [
      {
        role: 'user',
        content: [{ type: 'text', text: '旧问题' }],
        messageId: 'u1',
        sequence: 2,
        occurredAt: at(1),
        turnId: 't1',
      },
      {
        role: 'assistant',
        content: [{ type: 'text', text: '旧回答' }],
        messageId: 'a1',
        sequence: 3,
        occurredAt: at(2),
        turnId: 't1',
      },
      {
        role: 'user',
        content: [{ type: 'text', text: '新问题' }],
        messageId: 'u2',
        sequence: 5,
        occurredAt: at(3),
        turnId: 't2',
      },
      {
        role: 'assistant',
        content: [{ type: 'text', text: '新回答' }],
        messageId: 'a2',
        sequence: 6,
        occurredAt: at(4),
        turnId: 't2',
      },
    ],
  };
}

describe('compaction events and detail schema', () => {
  it('parses the three runtime events', () => {
    expect(
      agentRuntimeEventSchema.parse({ type: 'context-compacting', trigger: 'overflow' }),
    ).toEqual({
      type: 'context-compacting',
      trigger: 'overflow',
    });
    expect(
      agentRuntimeEventSchema.safeParse({
        type: 'context-compacted',
        compaction: {
          compactionId: 'c1',
          trigger: 'manual',
          coveredThroughMessageId: 'a1',
          coveredThroughSequence: 3,
          provider: 'p',
          model: 'm',
          tokensBefore: 10,
          tokensAfter: 5,
          usage: { inputTokens: 1 },
        },
      }).success,
    ).toBe(true);
    expect(
      agentRuntimeEventSchema.safeParse({
        type: 'context-compact-failed',
        trigger: 'auto',
        reason: 'compaction-empty',
      }).success,
    ).toBe(true);
    expect(
      agentRuntimeEventSchema.safeParse({ type: 'context-compacting', trigger: 'x' }).success,
    ).toBe(false);
  });

  it('defaults a Session detail without compactions to none', () => {
    const parsed = sessionDetailSchema.parse({
      id: 's',
      title: 't',
      lastSequence: 1,
      messages: [],
    });
    expect(parsed.compactions).toEqual([]);
  });
});

describe('compaction divider placement', () => {
  it('attaches the divider to the first row after the covered message', () => {
    const rows = conversationRows(projectConversation(detail([compaction])));
    expect(rows.map((row) => [row.id, row.compactedBefore?.compactionId])).toEqual([
      ['u1', undefined],
      ['t1', undefined],
      ['u2', 'c1'],
      ['t2', undefined],
    ]);
  });

  it('restores the same divider from a freshly loaded detail', () => {
    const first = projectConversation(detail([compaction]));
    const reloaded = projectConversation(detail([compaction]), first);
    expect(conversationRows(reloaded).find((row) => row.id === 'u2')?.compactedBefore).toEqual(
      compaction,
    );
  });

  it('shows no divider without a compaction', () => {
    const rows = conversationRows(projectConversation(detail([])));
    expect(rows.some((row) => row.compactedBefore !== undefined)).toBe(false);
  });
});

const snapshot: AgentExecutionSnapshot = {
  executionId: 'e',
  requestId: 'r',
  sessionId: 's',
  turnId: 't',
  userMessageId: 'u',
  status: 'running',
  cursor: 'e:r:0',
  createdAt: '2026-11-30T00:00:00.000Z',
  input: {
    provider: 'p',
    model: 'm',
    permissionMode: 'ask',
    userMessage: { role: 'user', content: [{ type: 'text', text: 'q' }] },
  },
  events: [],
};
const owner = {
  sessionId: 's',
  executionId: 'e',
  turnId: 't',
  userMessageId: 'u',
  runId: 'run',
  epoch: 1,
};

describe('live compaction status', () => {
  it('marks the reply while a summary is generated and clears it afterwards', () => {
    const projector = createLiveTurnProjector(owner, snapshot);
    expect(projector.getProjection().rowsById.get('t')?.compacting).toBeUndefined();
    projector.append({ type: 'context-compacting', trigger: 'auto' });
    expect(projector.getProjection().rowsById.get('t')?.compacting).toBe(true);
    projector.append({
      type: 'context-compacted',
      compaction: {
        compactionId: 'c1',
        trigger: 'auto',
        coveredThroughMessageId: 'a1',
        coveredThroughSequence: 3,
        provider: 'p',
        model: 'm',
        tokensBefore: 10,
        tokensAfter: 5,
      },
    });
    expect(projector.getProjection().rowsById.get('t')?.compacting).toBeUndefined();
  });

  it('clears the mark when the summary fails', () => {
    const projector = createLiveTurnProjector(owner, snapshot);
    projector.append({ type: 'context-compacting', trigger: 'overflow' });
    projector.append({ type: 'context-compact-failed', trigger: 'overflow', reason: 'x' });
    expect(projector.getProjection().rowsById.get('t')?.compacting).toBeUndefined();
  });
});

function rowProps(row: Parameters<typeof ConversationRow>[0]['row'], streaming = false) {
  return {
    row,
    sessionId: 's',
    projectId: 'p',
    turn: undefined,
    isLatestAssistant: streaming,
    isLastReply: false,
    canRetry: false,
    hasRetry: false,
    hasUser: false,
    status: streaming ? ('streaming' as const) : ('completed' as const),
    sessionHasWork: false,
    canCompose: false,
    onAction: () => {},
    uiState: createConversationUiState(),
    fileReviewStore: createTurnFileReviewStore(),
  };
}

describe('conversation row compaction UI', () => {
  it('renders a collapsed divider whose summary can be expanded', () => {
    render(
      <ConversationRow
        {...rowProps({
          id: 'u2',
          role: 'user',
          text: '新问题',
          reasoning: '',
          tools: [],
          occurredAt: '2026-11-30T08:00:03.000Z',
          compactedBefore: compaction,
        })}
      />,
    );
    const divider = screen.getByRole('group', { name: '已压缩更早的对话' }) as HTMLDetailsElement;
    expect(divider.open).toBe(false);
    expect(screen.getByText('已压缩更早的对话（可展开查看摘要）')).toBeTruthy();
    expect(divider.textContent).toContain('自动压缩');
    expect(divider.textContent).toContain('91k');
    divider.open = true;
    fireEvent(divider, new Event('toggle'));
    expect(screen.getByText('用户在修复登录问题；已读 src/login.ts。')).toBeTruthy();
  });

  it('shows the compacting status only on the streaming reply', () => {
    const row = {
      id: 't',
      role: 'assistant' as const,
      turnId: 't',
      text: '',
      reasoning: '',
      tools: [],
      occurredAt: '2026-11-30T08:00:03.000Z',
      compacting: true,
    };
    const { unmount } = render(<ConversationRow {...rowProps(row, true)} />);
    expect(screen.getByRole('status').textContent).toBe('正在压缩上下文…');
    unmount();
    render(<ConversationRow {...rowProps(row, false)} />);
    expect(screen.queryByText('正在压缩上下文…')).toBeNull();
  });
});

function panelContext(compactions: readonly SessionCompaction[]): PanelContext {
  return {
    statusKey: 'completed',
    statusLabel: '已完成',
    isRunning: false,
    hasRunningSessions: false,
    sessionLabel: '会话',
    folderPath: undefined,
    projectId: undefined,
    modelLabel: 'mock',
    turns: [],
    compactions,
    messages: [],
    errorMessage: null,
    formatTime: (occurredAt) => `T:${occurredAt.slice(11, 16)}`,
    onSetFolder: () => undefined,
    onJumpToMessage: () => undefined,
  };
}

describe('panels', () => {
  it('shows the latest compaction time and token counts in the context panel', () => {
    render(<ContextPanel {...panelContext([compaction])} />);
    const section = screen
      .getByRole('region', { name: '上下文' })
      .querySelector('[aria-label="上下文压缩"]')!;
    expect(section.textContent).toContain('T:08:30');
    expect(section.textContent).toContain('91k');
    expect(section.textContent).toContain('12k');
    expect(section.textContent).toContain('自动');
  });

  it('omits the compaction block when nothing was compacted', () => {
    render(<ContextPanel {...panelContext([])} />);
    expect(screen.queryByLabelText('上下文压缩')).toBeNull();
  });

  it('lists the summary usage separately in the usage panel', () => {
    render(<UsagePanel {...panelContext([compaction])} />);
    const section = screen.getByLabelText('压缩用量');
    expect(section.textContent).toContain('1 次摘要');
    expect(section.textContent).toContain('700');
    expect(section.textContent).toContain('40');
  });
});
