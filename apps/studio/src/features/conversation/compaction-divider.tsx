import type { ReactElement } from 'react';
import { ChevronRight, Layers } from 'lucide-react';
import { formatTokens } from './turn-stats.js';
import type { SessionCompaction } from '../workspace/workspace-types.js';
import './compaction-divider.css';

const triggerLabel: Readonly<Record<SessionCompaction['trigger'], string>> = {
  auto: '自动压缩',
  overflow: '溢出后压缩',
  manual: '手动压缩',
};

const timeFormat = new Intl.DateTimeFormat('zh-CN', {
  month: 'numeric',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

function formatCompactionTime(occurredAt: string): string {
  const date = new Date(occurredAt);
  return Number.isNaN(date.getTime()) ? '时间未知' : timeFormat.format(date);
}

/**
 * Divider shown where a model summary replaced the earlier conversation. The
 * covered messages stay in the Session; the summary can be expanded to read.
 */
export function CompactionDivider({
  compaction,
}: {
  readonly compaction: SessionCompaction;
}): ReactElement {
  return (
    <details className="compaction-divider" role="group" aria-label="已压缩更早的对话">
      <summary>
        <ChevronRight className="disclosure-icon" aria-hidden="true" />
        <Layers aria-hidden="true" />
        <span className="compaction-divider-title">已压缩更早的对话（可展开查看摘要）</span>
        <span className="compaction-divider-meta">
          {triggerLabel[compaction.trigger]} · {formatCompactionTime(compaction.occurredAt)} ·{' '}
          {formatTokens(compaction.tokensBefore)} → {formatTokens(compaction.tokensAfter)} tokens
        </span>
      </summary>
      <div className="compaction-divider-body">
        <p className="compaction-divider-note">
          以下摘要代替更早的对话发送给模型；原始消息仍保留在会话中，Agent 可用 recall
          取回工具结果原文。
        </p>
        <pre className="compaction-divider-summary">{compaction.summary}</pre>
      </div>
    </details>
  );
}

/** Shown while a summary of earlier history is being generated. */
export function CompactingStatus(): ReactElement {
  return (
    <div className="compaction-status" role="status">
      正在压缩上下文…
    </div>
  );
}
