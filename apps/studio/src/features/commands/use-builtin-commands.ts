import { useRef, useState } from 'react';
import { createMemoryClient } from '../memory/client.js';
import type { MemoryAccessLevel } from '../memory/types.js';
import { formatTokens } from '../conversation/turn-stats.js';
import type { CommandActions } from './command-actions.js';
import { CommandApiError } from './command-api.js';
import { compactSession } from './compact-api.js';
import { buildStatusRows, type StatusCardInput, type StatusRow } from './status-card.js';

/** What a built-in command reads from the app when it runs. */
export interface BuiltinCommandContext extends Omit<StatusCardInput, 'memoryAccess'> {
  readonly sessionId: string;
  readonly projectId: string;
  readonly provider: string;
  readonly model: string;
  readonly reasoningEffort: string | undefined;
}

export interface BuiltinCommandsOptions {
  /** Reads the latest app state at the moment a command runs. */
  readonly getContext: () => BuiltinCommandContext;
  /** Loads the Session detail again so a new compaction shows. */
  readonly reloadSession: (projectId: string, sessionId: string) => Promise<void>;
  readonly onNotice: (message: string) => void;
}

export interface BuiltinCommands {
  /** The functions the built-in actions run; the Server lists which actions exist. */
  readonly actions: CommandActions;
  /** The status card of one Session, or undefined when none is open. */
  statusFor(sessionId: string): readonly StatusRow[] | undefined;
  closeStatus(): void;
  /** Whether `/compact` is waiting for the summary of this Session. */
  isCompacting(sessionId: string): boolean;
}

const accessLabel: Readonly<Record<MemoryAccessLevel, string>> = {
  disabled: '已关闭',
  'read-only': '只读',
  'read-write': '读写',
};

async function readMemoryAccess(projectId: string): Promise<string> {
  const client = createMemoryClient();
  const [project, user] = await Promise.allSettled([
    client.access({ kind: 'project', projectId }),
    client.access({ kind: 'user' }),
  ]);
  const label = (result: PromiseSettledResult<{ readonly level: MemoryAccessLevel }>): string =>
    result.status === 'fulfilled' ? accessLabel[result.value.level] : '未知';
  return `项目：${label(project)} · 用户：${label(user)}`;
}

/**
 * Studio-handled slash command actions. `/compact` asks the Server to summarize older
 * history; `/status` shows a local card. Neither is sent to the model.
 */
export function useBuiltinCommands(options: BuiltinCommandsOptions): BuiltinCommands {
  const latest = useRef(options);
  latest.current = options;
  const [status, setStatus] = useState<{
    readonly sessionId: string;
    readonly rows: readonly StatusRow[];
  } | null>(null);
  const [compacting, setCompacting] = useState<ReadonlySet<string>>(new Set());
  const statusTicket = useRef(0);

  async function compact(): Promise<void> {
    const context = latest.current.getContext();
    const { sessionId } = context;
    if (sessionId === '') {
      latest.current.onNotice('请先打开一个会话再压缩上下文');
      return;
    }
    if (context.provider === '' || context.model === '') {
      latest.current.onNotice('请先选择模型再压缩上下文');
      return;
    }
    setCompacting((current) => new Set(current).add(sessionId));
    try {
      const result = await compactSession(sessionId, {
        provider: context.provider,
        model: context.model,
        reasoningEffort: context.reasoningEffort,
      });
      if (result.status === 'skipped') {
        latest.current.onNotice('没有可压缩的更早对话：最近几轮会原样保留');
        return;
      }
      await latest.current.reloadSession(context.projectId, sessionId);
      latest.current.onNotice(
        `已压缩更早的对话：${formatTokens(result.compaction.tokensBefore)} → ${formatTokens(result.compaction.tokensAfter)} tokens`,
      );
    } catch (error: unknown) {
      latest.current.onNotice(
        error instanceof CommandApiError ? error.message : '压缩上下文失败，请稍后重试',
      );
    } finally {
      setCompacting((current) => {
        const next = new Set(current);
        next.delete(sessionId);
        return next;
      });
    }
  }

  async function showStatus(): Promise<void> {
    const context = latest.current.getContext();
    if (context.sessionId === '') {
      latest.current.onNotice('请先打开一个会话再查看状态');
      return;
    }
    const ticket = ++statusTicket.current;
    const memoryAccess = await readMemoryAccess(context.projectId).catch(() => '未知');
    if (ticket !== statusTicket.current) return;
    setStatus({
      sessionId: context.sessionId,
      rows: buildStatusRows({ ...context, memoryAccess }),
    });
  }

  return {
    actions: {
      compact: () => void compact(),
      status: () => void showStatus(),
    },
    statusFor: (sessionId) => (status?.sessionId === sessionId ? status.rows : undefined),
    closeStatus: () => {
      statusTicket.current += 1;
      setStatus(null);
    },
    isCompacting: (sessionId) => compacting.has(sessionId),
  };
}
