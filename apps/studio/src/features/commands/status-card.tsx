import type { ReactElement } from 'react';
import { X } from 'lucide-react';
import { formatPercent, formatTokens } from '../conversation/turn-stats.js';
import type { ContextBreakdown, SessionCompaction } from '../workspace/workspace-types.js';
import './status-card.css';

/** What `/status` reads at the moment it runs; nothing here is written to the Session. */
export interface StatusCardInput {
  readonly modelLabel: string;
  /** `低` / `中` / `高`, or undefined when the provider default applies. */
  readonly reasoningLabel: string | undefined;
  readonly permissionLabel: string;
  /** Display name of the Agent the next message uses. */
  readonly agentLabel?: string;
  readonly context: ContextBreakdown | undefined;
  readonly compaction: SessionCompaction | undefined;
  readonly runStatusLabel: string;
  readonly queuedCount: number;
  readonly folderPath: string | undefined;
  /** Already formatted, such as `项目：读写 · 用户：只读`. */
  readonly memoryAccess: string;
  readonly formatTime: (occurredAt: string) => string;
}

export interface StatusRow {
  readonly label: string;
  readonly value: string;
}

const compactionTrigger = { auto: '自动', overflow: '溢出后', manual: '手动' } as const;

/** The rows of the status card, in display order. */
export function buildStatusRows(input: StatusCardInput): readonly StatusRow[] {
  const { context, compaction } = input;
  return [
    {
      label: '模型',
      value:
        input.reasoningLabel === undefined
          ? input.modelLabel
          : `${input.modelLabel} · 推理强度 ${input.reasoningLabel}`,
    },
    { label: 'Agent', value: input.agentLabel ?? 'Weave Agent' },
    { label: '权限模式', value: input.permissionLabel },
    {
      label: '上下文占用',
      value:
        context === undefined
          ? '尚无请求记录'
          : `${formatTokens(context.sentTokens)} / ${formatTokens(context.windowTokens)}（${formatPercent(context.ratio)}，最近一次估算）`,
    },
    {
      label: '最近一次压缩',
      value:
        compaction === undefined
          ? '尚未压缩'
          : `${input.formatTime(compaction.occurredAt)} · ${compactionTrigger[compaction.trigger]} · ${formatTokens(compaction.tokensBefore)} → ${formatTokens(compaction.tokensAfter)} tokens`,
    },
    { label: '运行状态', value: `${input.runStatusLabel} · 排队 ${input.queuedCount} 个` },
    { label: '项目文件夹', value: input.folderPath ?? '未选择' },
    { label: '记忆访问', value: input.memoryAccess },
  ];
}

/** A card in the conversation area; it is local to Studio and can be dismissed. */
export function StatusCard({
  rows,
  onClose,
}: {
  readonly rows: readonly StatusRow[];
  readonly onClose: () => void;
}): ReactElement {
  return (
    <section className="status-card" role="region" aria-label="会话状态">
      <header className="status-card-header">
        <h3>会话状态</h3>
        <button type="button" aria-label="关闭状态卡" onClick={onClose}>
          <X aria-hidden="true" />
        </button>
      </header>
      <dl className="status-card-rows">
        {rows.map((row) => (
          <div key={row.label}>
            <dt>{row.label}</dt>
            <dd>{row.value}</dd>
          </div>
        ))}
      </dl>
      <p className="status-card-note">仅本地显示，不会写入会话。</p>
    </section>
  );
}

/** Shown while `/compact` waits for the model summary. */
export function CompactProgress(): ReactElement {
  return (
    <div className="status-card status-card-progress" role="status">
      正在压缩上下文…
    </div>
  );
}
