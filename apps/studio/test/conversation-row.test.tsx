// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ToolStep } from '../src/features/conversation/tool-step.js';
import { ConversationRow } from '../src/features/conversation/conversation-row.js';
import { createConversationUiState } from '../src/features/conversation/conversation-ui-state.js';
import {
  AgentTasksContext,
  type AgentTasksContextValue,
} from '../src/features/tasks/task-context.js';
import { createTurnFileReviewStore } from '../src/features/file-undo/turn-file-review-store.js';

afterEach(cleanup);
const tool = {
  toolCallId: 'same-id',
  name: 'read_file',
  arguments: '{"path":"source.ts","secret":"complete arguments"}',
  result: 'complete result sentinel',
  status: 'completed' as const,
};
describe('lazy tool details', () => {
  it('mounts parameters and full result only while its details are open', () => {
    const { container } = render(<ToolStep tool={tool} />);
    expect(container.querySelector('[data-tool-parameters]')).toBeNull();
    const details = container.querySelector('details')!;
    details.open = true;
    fireEvent(details, new Event('toggle'));
    expect(container.querySelector('[data-tool-parameters]')?.textContent).toContain(
      'complete arguments',
    );
    expect(screen.getByText('complete result sentinel')).toBeTruthy();
    details.open = false;
    fireEvent(details, new Event('toggle'));
    expect(container.querySelector('[data-tool-parameters]')).toBeNull();
  });
  it('restores process and exact tool disclosures after a virtual row remount', () => {
    const uiState = createConversationUiState();
    const fileReviewStore = createTurnFileReviewStore();
    const props = {
      row: {
        id: 'row',
        role: 'assistant' as const,
        turnId: 'turn',
        text: 'answer',
        reasoning: 'reasoning sentinel',
        tools: [tool],
        occurredAt: '2026-11-24T00:00:00Z',
      },
      sessionId: 'session',
      projectId: 'project',
      turn: undefined,
      isLatestAssistant: false,
      isLastReply: false,
      canRetry: false,
      hasRetry: false,
      hasUser: false,
      status: 'completed' as const,
      sessionHasWork: false,
      canCompose: false,
      onAction: () => {},
      uiState,
      fileReviewStore,
    };
    const view = render(<ConversationRow {...props} />);
    expect(screen.queryByText('reasoning sentinel')).toBeNull();
    const process = screen.getByRole('group', { name: '本轮过程' }) as HTMLDetailsElement;
    process.open = true;
    fireEvent(process, new Event('toggle'));
    const details = view.container.querySelector('[data-tool-call-id]') as HTMLDetailsElement;
    details.open = true;
    fireEvent(details, new Event('toggle'));
    expect(screen.getByText('complete result sentinel')).toBeTruthy();
    view.unmount();
    render(<ConversationRow {...props} />);
    expect(screen.getByText('reasoning sentinel')).toBeTruthy();
    expect(screen.getByText('complete result sentinel')).toBeTruthy();
  });
});

describe('messages inserted into a running turn', () => {
  const common = {
    sessionId: 'session',
    projectId: 'project',
    turn: undefined,
    isLatestAssistant: false,
    canRetry: false,
    hasRetry: false,
    status: 'completed' as const,
    sessionHasWork: false,
    canCompose: false,
    onAction: () => {},
    uiState: createConversationUiState(),
    fileReviewStore: createTurnFileReviewStore(),
  };
  it('labels the inserted user message', () => {
    render(
      <ConversationRow
        {...common}
        isLastReply={false}
        hasUser={true}
        row={{
          id: 'ins',
          role: 'user',
          turnId: 'turn',
          delivery: 'insert',
          text: 'also this',
          reasoning: '',
          tools: [],
          occurredAt: '2026-11-24T00:00:00Z',
        }}
      />,
    );
    expect(screen.getByText('运行中插入')).toBeTruthy();
    expect(screen.getByText('also this')).toBeTruthy();
  });
  it('shows no empty-reply placeholder for a tool-only reply that precedes the inserted message', () => {
    render(
      <ConversationRow
        {...common}
        isLastReply={false}
        hasUser={true}
        row={{
          id: 'turn',
          role: 'assistant',
          turnId: 'turn',
          text: '',
          reasoning: '',
          tools: [tool],
          occurredAt: '2026-11-24T00:00:00Z',
        }}
      />,
    );
    expect(screen.queryByText('暂无回复')).toBeNull();
    expect(screen.queryByText('Agent 没有返回文本')).toBeNull();
  });
});

describe('turn task card', () => {
  const baseTask = {
    taskId: '00000000-0000-4000-8000-000000000001',
    rootSessionId: 'session',
    parentSessionId: 'session',
    parentTurnId: 'turn',
    childSessionId: '10000000-0000-4000-8000-000000000001',
    childExecutionId: '20000000-0000-4000-8000-000000000001',
    childTurnId: '30000000-0000-4000-8000-000000000001',
    title: '检查变更',
    access: 'read-only',
    permissionMode: 'ask',
    acceptedAt: '2026-11-30T00:00:00.000Z',
    status: 'running',
    resultKind: 'none',
    preview: '',
    previewTruncated: false,
    pendingApprovalIds: [],
    pendingApprovalCount: 0,
  } as const;
  const value: AgentTasksContextValue = {
    tasks: [
      baseTask,
      { ...baseTask, taskId: '00000000-0000-4000-8000-000000000002', title: '改写文档' },
    ],
    totalCount: 2,
    pending: new Set<string>(),
    error: undefined,
    reconnecting: false,
    hasMore: false,
    loadingPage: false,
    loadMore: () => {},
    stop: () => {},
    openChild: () => {},
    openPanel: () => {},
  };
  function rowProps(isLastReply: boolean) {
    return {
      row: {
        id: 'row',
        role: 'assistant' as const,
        turnId: 'turn',
        text: 'answer',
        reasoning: '',
        tools: [
          { ...tool, name: 'agent_spawn', arguments: '{"title":"检查变更"}', toolCallId: 'a' },
          { ...tool, name: 'agent_wait', arguments: '{"taskIds":["x","y"]}', toolCallId: 'b' },
        ],
        occurredAt: '2026-11-30T00:00:00Z',
      },
      sessionId: 'session',
      projectId: 'project',
      turn: undefined,
      isLatestAssistant: false,
      isLastReply,
      canRetry: false,
      hasRetry: false,
      hasUser: false,
      status: 'completed' as const,
      sessionHasWork: false,
      canCompose: false,
      onAction: () => {},
      uiState: createConversationUiState(),
      fileReviewStore: createTurnFileReviewStore(),
    };
  }
  it('shows one card for the turn on its last reply row', () => {
    render(
      <AgentTasksContext.Provider value={value}>
        <ConversationRow {...rowProps(true)} />
      </AgentTasksContext.Provider>,
    );
    expect(screen.getAllByLabelText('子任务汇总')).toHaveLength(1);
    expect(screen.getByText('子任务 · 2 个并行中')).toBeTruthy();
  });
  it('shows no card on earlier rows of the same turn', () => {
    render(
      <AgentTasksContext.Provider value={value}>
        <ConversationRow {...rowProps(false)} />
      </AgentTasksContext.Provider>,
    );
    expect(screen.queryByLabelText('子任务汇总')).toBeNull();
  });
});
