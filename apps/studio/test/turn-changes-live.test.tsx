// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConversationTimeline } from '../src/features/conversation/conversation-timeline.js';
import { projectConversationView } from '../src/features/conversation/conversation-model.js';
import type {
  ConversationRow,
  ConversationSnapshot,
  LiveConversationOverlay,
} from '../src/features/conversation/conversation-types.js';
import { createConversationUiState } from '../src/features/conversation/conversation-ui-state.js';
import { createTurnFileReviewStore } from '../src/features/file-undo/turn-file-review-store.js';
import type { TurnSummary } from '../src/features/workspace/workspace-types.js';

beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get: () => 600,
  });
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get: () => 800,
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const at = '2026-11-24T00:00:00.000Z';
const user: ConversationRow = {
  id: 'u',
  role: 'user',
  turnId: 't',
  text: 'go',
  reasoning: '',
  tools: [],
  occurredAt: at,
};
function assistant(id: string, over: Partial<ConversationRow> = {}): ConversationRow {
  return {
    id,
    role: 'assistant',
    turnId: 't',
    text: 'done',
    reasoning: '',
    tools: [{ toolCallId: 'c', name: 'write_file', arguments: '{}', status: 'completed' }],
    occurredAt: at,
    ...over,
  };
}
const turn = (status: string) =>
  ({ turnId: 't', status, modelSteps: [], toolResults: [] }) as unknown as TurnSummary;

/** A snapshot whose assistant reply still lives only in a live overlay. */
function liveSnapshot(status: string): ConversationSnapshot {
  const base = projectConversationView({
    sessionId: 's',
    detailKnown: true,
    messages: [user],
    turns: [],
  });
  const reply = assistant('live-a');
  const overlay: LiveConversationOverlay = {
    sessionId: 's',
    rowIds: [reply.id],
    rowsById: new Map([[reply.id, reply]]),
    turnById: new Map([['t', turn(status)]]),
    userByTurn: new Map(),
    lastReplyIdByTurn: new Map([['t', reply.id]]),
    retryByTurn: new Map(),
    toolOwnerByKey: new Map(),
    durableOwnerByKey: new Map(),
    latestAssistantId: reply.id,
    owner: {
      sessionId: 's',
      executionId: 'e',
      turnId: 't',
      userMessageId: 'u',
      runId: 'r',
      epoch: 1,
    },
  };
  return {
    ...base,
    rowIds: ['u', reply.id],
    liveOverlays: new Map([['e', overlay]]),
    latestAssistantId: reply.id,
  };
}

function timelineProps(
  snapshot: ConversationSnapshot,
  store: ReturnType<typeof createTurnFileReviewStore>,
) {
  return {
    snapshot,
    projectId: 'p',
    status: 'completed' as const,
    sessionHasWork: false,
    canCompose: true,
    onAction: vi.fn(),
    uiState: createConversationUiState(),
    fileReviewStore: store,
  };
}
const reviewResponse = () =>
  new Response(
    JSON.stringify({
      turnId: 't',
      files: [{ path: 'a.ts', existedBefore: false, previousContent: '', afterContent: 'x\n' }],
    }),
  );

describe('changes card for a Turn that only exists as a live overlay', () => {
  it('does not render or request while the Turn is still running', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => reviewResponse());
    vi.stubGlobal('fetch', fetchMock);
    render(
      <ConversationTimeline
        {...timelineProps(liveSnapshot('running'), createTurnFileReviewStore())}
      />,
    );
    await screen.findByText('done');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(document.querySelector('.turn-changes')).toBeNull();
  });

  it('shows the card as soon as the live Turn is no longer running, and keeps one request after history merges', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => reviewResponse());
    vi.stubGlobal('fetch', fetchMock);
    const store = createTurnFileReviewStore();
    const view = render(
      <ConversationTimeline {...timelineProps(liveSnapshot('running'), store)} />,
    );
    await screen.findByText('done');
    expect(document.querySelector('.turn-changes')).toBeNull();
    view.rerender(<ConversationTimeline {...timelineProps(liveSnapshot('completed'), store)} />);
    await screen.findByText('1 个文件已更改 · 1 处新增');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // History merges back: the durable reply has a different id and the persisted marker.
    const merged = projectConversationView({
      sessionId: 's',
      detailKnown: true,
      messages: [user, assistant('durable-a')],
      turns: [turn('completed')],
    });
    view.rerender(<ConversationTimeline {...timelineProps(merged, store)} />);
    await waitFor(() => expect(screen.getAllByText('1 个文件已更改 · 1 处新增')).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
