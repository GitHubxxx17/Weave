// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConversationRow } from '../src/features/conversation/conversation-row.js';
import { projectConversationView } from '../src/features/conversation/conversation-model.js';
import type { ConversationRow as RowData } from '../src/features/conversation/conversation-types.js';
import { createConversationUiState } from '../src/features/conversation/conversation-ui-state.js';
import { createTurnFileReviewStore } from '../src/features/file-undo/turn-file-review-store.js';
import {
  AgentTasksContext,
  type AgentTasksContextValue,
} from '../src/features/tasks/task-context.js';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const at = '2026-11-24T00:00:00.000Z';
const tasks = { tasks: [], loading: false } as unknown as AgentTasksContextValue;
function assistant(id: string, over: Partial<RowData> = {}): RowData {
  return {
    id,
    role: 'assistant',
    turnId: 't',
    text: '',
    reasoning: '',
    tools: [],
    occurredAt: at,
    ...over,
  };
}
function tool(name: string, status: 'completed' | 'failed', id = name): RowData['tools'][number] {
  return { toolCallId: id, name, arguments: '{}', status };
}
function view(rows: RowData[]) {
  return projectConversationView({ sessionId: 's', detailKnown: true, messages: rows, turns: [] });
}
function lastReply(snapshot: ReturnType<typeof view>) {
  return snapshot.rowsById.get(snapshot.lastReplyIdByTurn.get('t')!)!;
}

describe('which turns can have a changes card', () => {
  it('marks the last reply when any row of the turn completed write_file or edit_file', () => {
    const snapshot = view([
      assistant('a1', { tools: [tool('write_file', 'completed')] }),
      assistant('a2', { text: 'done' }),
    ]);
    expect(lastReply(snapshot).id).toBe('a2');
    expect(lastReply(snapshot).turnFileWrite).toBe(true);
    expect(snapshot.rowsById.get('a1')?.turnFileWrite).toBeUndefined();
    expect(
      lastReply(view([assistant('b', { text: 'x', tools: [tool('edit_file', 'completed')] })]))
        .turnFileWrite,
    ).toBe(true);
  });
  it('does not mark turns with only failed writes, other tools or plain text', () => {
    expect(
      lastReply(view([assistant('a', { tools: [tool('write_file', 'failed')], text: 'no' })]))
        .turnFileWrite,
    ).toBeUndefined();
    expect(
      lastReply(
        view([
          assistant('a', {
            text: 'no',
            tools: [tool('run_command', 'completed'), tool('read_file', 'completed')],
          }),
        ]),
      ).turnFileWrite,
    ).toBeUndefined();
    expect(lastReply(view([assistant('a', { text: 'hi' })])).turnFileWrite).toBeUndefined();
  });
  it('keeps row identity stable across identical projections', () => {
    const rows = [assistant('a', { text: 'x', tools: [tool('write_file', 'completed')] })];
    const first = view(rows);
    const second = projectConversationView(
      { sessionId: 's', detailKnown: true, messages: rows, turns: [] },
      first,
    );
    expect(second.rowsById.get('a')).toBe(first.rowsById.get('a'));
  });
});

describe('changes card in a reply row', () => {
  function renderRow(row: RowData) {
    return render(
      <AgentTasksContext.Provider value={tasks}>
        <ConversationRow
          row={row}
          sessionId="s"
          projectId="p"
          turn={undefined}
          isLatestAssistant={false}
          isLastReply={true}
          canRetry={false}
          hasRetry={false}
          hasUser={false}
          status="completed"
          sessionHasWork={false}
          canCompose={true}
          onAction={() => {}}
          uiState={createConversationUiState()}
          fileReviewStore={createTurnFileReviewStore()}
        />
      </AgentTasksContext.Provider>,
    );
  }
  it('neither renders nor requests a review without a file write tool', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    renderRow(assistant('a', { text: 'plain answer', tools: [tool('run_command', 'failed')] }));
    await screen.findByText('plain answer');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(document.querySelector('.turn-changes')).toBeNull();
  });
  it('requests the review for a write turn and places the card before the footer', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          turnId: 't',
          files: [{ path: 'a.ts', existedBefore: false, previousContent: '', afterContent: 'x\n' }],
        }),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
    renderRow(assistant('a', { text: 'wrote it', turnFileWrite: true }));
    await screen.findByText('1 个文件已更改 · 1 处新增');
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/file-undo?turnId=t');
    const card = document.querySelector('.turn-changes')!;
    const footer = document.querySelector('.message-footer')!;
    expect(card.compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
  it('shows nothing when the Server reports no file changes', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ turnId: 't', files: [] })));
    vi.stubGlobal('fetch', fetchMock);
    renderRow(assistant('a', { text: 'wrote it', turnFileWrite: true }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(document.querySelector('.turn-changes')).toBeNull();
  });
});
