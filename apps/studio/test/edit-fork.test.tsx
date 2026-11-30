// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EditForkDialog } from '../src/features/fork/edit-fork-dialog.js';
import { forkErrorMessage } from '../src/features/fork/fork-api.js';
import { useEditFork } from '../src/features/fork/use-edit-fork.js';
import { ConversationRow } from '../src/features/conversation/conversation-row.js';
import { createConversationUiState } from '../src/features/conversation/conversation-ui-state.js';
import { createTurnFileReviewStore } from '../src/features/file-undo/turn-file-review-store.js';
import forkFixture from '../../../test/fixtures/http-contract/fork.json';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const target = {
  sessionId: 's',
  turnId: 't',
  text: 'original text',
  images: [{ mediaType: 'image/png', data: 'AAAA' }],
};

describe('EditForkDialog', () => {
  it('prefills text and images, warns that files are not restored, and submits the edit', () => {
    const onSubmit = vi.fn();
    render(
      <EditForkDialog
        target={target}
        busy={false}
        error={null}
        onCancel={() => {}}
        onSubmit={onSubmit}
      />,
    );
    const field = screen.getByLabelText('修改消息') as HTMLTextAreaElement;
    expect(field.value).toBe('original text');
    expect(screen.getByRole('note').textContent).toContain(
      '分叉不会恢复文件，项目文件夹保持当前状态',
    );
    expect(screen.getByAltText('图片 1')).toBeTruthy();
    fireEvent.change(field, { target: { value: '  edited  ' } });
    fireEvent.click(screen.getByRole('button', { name: '分叉并发送' }));
    expect(onSubmit).toHaveBeenCalledWith('edited', target.images);
  });

  it('can drop an image, refuses an empty message and locks while busy', () => {
    const onSubmit = vi.fn();
    const { rerender } = render(
      <EditForkDialog
        target={target}
        busy={false}
        error={null}
        onCancel={() => {}}
        onSubmit={onSubmit}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: '移除图片 1' }));
    fireEvent.change(screen.getByLabelText('修改消息'), { target: { value: '   ' } });
    expect((screen.getByRole('button', { name: '分叉并发送' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    fireEvent.change(screen.getByLabelText('修改消息'), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: '分叉并发送' }));
    expect(onSubmit).toHaveBeenCalledWith('x', []);
    rerender(
      <EditForkDialog
        target={target}
        busy={true}
        error="失败"
        onCancel={() => {}}
        onSubmit={onSubmit}
      />,
    );
    expect((screen.getByRole('button', { name: '正在分叉…' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(screen.getByRole('alert').textContent).toBe('失败');
  });

  it('cancels with Escape', () => {
    const onCancel = vi.fn();
    render(
      <EditForkDialog
        target={target}
        busy={false}
        error={null}
        onCancel={onCancel}
        onSubmit={() => {}}
      />,
    );
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onCancel).toHaveBeenCalled();
  });
});

describe('useEditFork', () => {
  const ok = () =>
    Response.json(
      { session: forkFixture.session, execution: forkFixture.execution },
      { status: 201 },
    );

  it('posts the edited message and opens the new Session once', async () => {
    const calls: { url: string; body: unknown }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        calls.push({ url: String(url), body: JSON.parse(String(init.body)) });
        return ok();
      }),
    );
    const onForked = vi.fn();
    const { result } = renderHook(() => useEditFork({ onForked }));
    act(() => result.current.open(target));
    await act(async () => result.current.submit('edited', target.images));
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toContain('/sessions/s/fork');
    expect(calls[0]!.body).toMatchObject({
      turnId: 't',
      message: {
        role: 'user',
        content: [
          { type: 'text', text: 'edited' },
          { type: 'image', mediaType: 'image/png', data: 'AAAA' },
        ],
      },
    });
    expect(onForked).toHaveBeenCalledWith(expect.objectContaining({ id: forkFixture.session.id }));
    expect(result.current.target).toBeNull();
  });

  it('keeps the request id across a lost response but not after a definite refusal', async () => {
    const ids: string[] = [];
    const responses = [
      () => {
        throw new TypeError('network down');
      },
      () =>
        Response.json({ error: { code: 'session-fork-conflict', message: 'x' } }, { status: 409 }),
      () =>
        Response.json({ error: { code: 'session-fork-conflict', message: 'x' } }, { status: 409 }),
    ];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        ids.push((JSON.parse(String(init.body)) as { requestId: string }).requestId);
        return responses.shift()!();
      }),
    );
    const { result } = renderHook(() => useEditFork({ onForked: () => {} }));
    act(() => result.current.open(target));
    await act(async () => result.current.submit('edited', []));
    await waitFor(() => expect(result.current.busy).toBe(false));
    await act(async () => result.current.submit('edited', []));
    await act(async () => result.current.submit('edited', []));
    expect(ids[1]).toBe(ids[0]);
    expect(ids[2]).not.toBe(ids[1]);
    expect(result.current.error).toBe('分叉请求冲突，请重新打开编辑框再试。');
  });

  it('describes known failures in Chinese and never shows raw Server text', () => {
    expect(forkErrorMessage({ code: 'session-fork-turn-incomplete' })).toContain('还在运行');
    expect(forkErrorMessage({ code: 'something-else', message: 'secret path' })).toBe(
      '无法分叉，请稍后重试。',
    );
  });
});

describe('fork entry on a user message', () => {
  const common = {
    sessionId: 'session',
    projectId: 'project',
    isLatestAssistant: false,
    isLastReply: false,
    canRetry: false,
    hasRetry: false,
    hasUser: true,
    status: 'completed' as const,
    sessionHasWork: false,
    uiState: createConversationUiState(),
    fileReviewStore: createTurnFileReviewStore(),
  };
  const row = {
    id: 'u',
    role: 'user' as const,
    turnId: 'turn',
    text: 'hello',
    reasoning: '',
    tools: [],
    occurredAt: '2026-11-24T00:00:00Z',
  };
  const turn = (status: 'running' | 'completed' | 'failed' | 'cancelled') => ({
    turnId: 'turn',
    status,
    startedAt: '2026-11-24T00:00:00Z',
    modelSteps: [],
    toolResults: [],
    toolCalls: 0,
    failedToolCalls: 0,
  });

  it('is offered on a finished turn and reports the exact turn', () => {
    const onAction = vi.fn();
    render(
      <ConversationRow
        {...common}
        row={row}
        turn={turn('completed')}
        canCompose
        onAction={onAction}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /编辑并分叉/ }));
    expect(onAction).toHaveBeenCalledWith({ type: 'fork', sessionId: 'session', turnId: 'turn' });
  });

  it.each([
    ['a running turn', { turn: turn('running'), canCompose: true, row }],
    ['a read-only session', { turn: turn('completed'), canCompose: false, row }],
    [
      'an inserted message',
      { turn: turn('completed'), canCompose: true, row: { ...row, delivery: 'insert' as const } },
    ],
  ])('is not offered for %s', (_name, props) => {
    render(<ConversationRow {...common} {...props} onAction={() => {}} />);
    expect(screen.queryByRole('button', { name: /编辑并分叉/ })).toBeNull();
  });
});
