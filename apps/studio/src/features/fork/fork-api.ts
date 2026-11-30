import { z } from 'zod';
import { agentExecutionSnapshotSchema } from '../agent/agent-execution-types.js';
import { requestExecutionJson } from '../agent/agent-execution-client.js';
import { sessionDetailSchema, type SessionDetail } from '../workspace/workspace-types.js';
import type { AgentExecutionSnapshot } from '../agent/agent-execution-types.js';

const forkResponseSchema = z.strictObject({
  session: sessionDetailSchema,
  execution: agentExecutionSnapshotSchema,
});

export interface ForkRequest {
  /** Stable per user confirmation: retrying the same request reuses the new Session. */
  readonly requestId: string;
  readonly turnId: string;
  readonly message: {
    readonly role: 'user';
    readonly content: readonly (
      | { readonly type: 'text'; readonly text: string }
      | { readonly type: 'image'; readonly mediaType: string; readonly data: string }
    )[];
  };
}

export interface ForkResult {
  readonly session: SessionDetail;
  readonly execution: AgentExecutionSnapshot;
}

/** Copies the history before `turnId` into a new Session and starts the edited message there. */
export function forkSession(sessionId: string, request: ForkRequest): Promise<ForkResult> {
  return requestExecutionJson(
    `/sessions/${encodeURIComponent(sessionId)}/fork`,
    forkResponseSchema,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
    },
  );
}

const forkErrorMessages: Readonly<Record<string, string>> = {
  'session-not-found': '原会话不存在，请刷新后重试。',
  'session-deleted': '原会话已经删除。',
  'session-fork-turn-not-found': '找不到要分叉的回合，请刷新后重试。',
  'session-fork-turn-incomplete': '这一轮还在运行，完成后才能编辑并分叉。',
  'session-fork-history-unfinished': '更早的回合还没有结束，暂时不能分叉。',
  'session-fork-task-session': '子任务会话不能分叉。',
  'session-fork-settings-unavailable': '这一轮没有记录模型设置（旧会话），无法分叉。',
  'session-fork-history-invalid': '这条消息之前的历史无法复制，无法分叉。',
  'session-fork-conflict': '分叉请求冲突，请重新打开编辑框再试。',
  'execution-queue-full': '新会话的队列已满，请稍后重试。',
  'execution-invalid-input': '消息内容无效，请检查后重试。',
};

/** User-facing text for a failed fork; the Server's own message is never shown raw. */
export function forkErrorMessage(error: unknown): string {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code: unknown }).code)
      : '';
  return forkErrorMessages[code] ?? '无法分叉，请稍后重试。';
}
