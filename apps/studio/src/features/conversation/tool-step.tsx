import { memo, useMemo, useState, type ReactElement } from 'react';
import {
  Check,
  ChevronRight,
  CircleAlert,
  FilePen,
  FileText,
  LoaderCircle,
  Search,
  Wrench,
  type LucideIcon,
} from 'lucide-react';
import { agentToolSummary } from '../tasks/task-summary.js';

export type ToolStepStatus = 'called' | 'executing' | 'completed' | 'failed';

/** Why the Server refused a call with `tool-not-permitted`. */
export interface ToolDenial {
  readonly reason: 'agent-allowlist' | 'task-scope' | 'run-authority';
  readonly agentId?: string | undefined;
  readonly agentName?: string | undefined;
}

/** The one-line Chinese explanation shown on a refused tool call. */
export function denialText(denial: ToolDenial): string {
  const agent = denial.agentName ?? denial.agentId;
  const who = agent === undefined ? '当前 Agent' : `当前 Agent「${agent}」`;
  switch (denial.reason) {
    case 'agent-allowlist':
      return `${who}不允许使用这个工具`;
    case 'task-scope':
      return `子任务的权限范围不包含这个工具（受父任务与${who}的权限交集限制）`;
    case 'run-authority':
      return '这个工具不在本次运行的授权范围内';
  }
}

export interface ToolStepData {
  readonly toolCallId: string;
  readonly name: string;
  readonly arguments: string;
  readonly status: ToolStepStatus;
  readonly result?: string | undefined;
  readonly denial?: ToolDenial | undefined;
}

const statusLabels: Record<ToolStepStatus, string> = {
  called: '已调用',
  executing: '执行中',
  completed: '已完成',
  failed: '失败',
};

function parseArguments(argumentsText: string): unknown {
  try {
    return JSON.parse(argumentsText) as unknown;
  } catch {
    return undefined;
  }
}

/** Pulls a `path` argument out for the collapsed heading, when present. */
function toolTarget(parsed: unknown): string | undefined {
  if (typeof parsed === 'object' && parsed !== null && 'path' in parsed) {
    const value = (parsed as { path: unknown }).path;
    return typeof value === 'string' ? value : undefined;
  }
  return undefined;
}

/** Shows JSON arguments indented; anything else is shown as received. */
function formatArguments(argumentsText: string, parsed: unknown): string {
  return parsed === undefined ? argumentsText : JSON.stringify(parsed, null, 2);
}

function toolIcon(name: string): LucideIcon {
  if (name === 'read_file') {
    return FileText;
  }
  if (name === 'write_file') {
    return FilePen;
  }
  return name.includes('search') ? Search : Wrench;
}

/** The result text a user Hook's refusal leaves in place of the tool's result. */
const hookBlockPattern = /^\[Hook (.{1,80}?) 阻止了这次调用\]/;

/** The name of the user Hook that stopped this call, when one did. */
export function blockingHookName(result: string | undefined): string | undefined {
  return result === undefined ? undefined : hookBlockPattern.exec(result)?.[1];
}

function statusLabel(tool: ToolStepData): string {
  return tool.status === 'failed' && tool.result?.includes('tool-approval-rejected') === true
    ? '已拒绝'
    : statusLabels[tool.status];
}

/**
 * One tool call rendered as a compact, collapsed row.
 *
 * The heading shows the tool, its target path, and its status; the formatted
 * arguments and the result are revealed on expand inside bounded scroll boxes
 * so a large file never stretches the conversation.
 */
export const ToolStep = memo(function ToolStep({
  tool,
  defaultOpen = false,
  showTime,
  open: controlledOpen,
  onOpenChange,
}: {
  readonly tool: ToolStepData;
  readonly defaultOpen?: boolean;
  readonly showTime?: string;
  readonly open?: boolean;
  readonly onOpenChange?: (toolCallId: string, open: boolean) => void;
}): ReactElement {
  const [localOpen, setLocalOpen] = useState(defaultOpen);
  const open = controlledOpen ?? localOpen;
  const parsed = useMemo(() => parseArguments(tool.arguments), [tool.arguments]);
  // agent_status / agent_wait / agent_cancel show one plain line; the raw JSON stays in the details.
  const target = agentToolSummary(tool.name, parsed) ?? toolTarget(parsed);
  const Icon = toolIcon(tool.name);
  const label = statusLabel(tool);
  const blockedBy = blockingHookName(tool.result);

  return (
    <details
      className={`tool-step tool-step-${tool.status}`}
      data-tool-call-id={tool.toolCallId}
      open={open}
      onToggle={(event) => {
        const next = event.currentTarget.open;
        if (next === open) return;
        setLocalOpen(next);
        onOpenChange?.(tool.toolCallId, next);
      }}
    >
      <summary className="tool-step-heading">
        <ChevronRight className="disclosure-icon" aria-hidden="true" />
        <span className="tool-step-icon" aria-hidden="true">
          <Icon />
        </span>
        <strong className="tool-step-name">{tool.name}</strong>
        <code className="tool-step-target" title={target}>
          {target ?? ''}
        </code>
        {blockedBy === undefined ? null : (
          <span className="tool-step-hook-tag" title={`Hook ${blockedBy} 阻止了这次调用`}>
            Hook {blockedBy} 阻止
          </span>
        )}
        {tool.denial === undefined ? null : (
          <span className="tool-step-hook-tag" title={denialText(tool.denial)}>
            已拦截
          </span>
        )}
        {showTime === undefined ? null : <span className="tool-step-time">{showTime}</span>}
        <span className={`tool-step-status tool-step-status-${tool.status}`} title={label}>
          {tool.status === 'completed' ? <Check aria-hidden="true" /> : null}
          {tool.status === 'executing' ? (
            <LoaderCircle className="spin-icon" aria-hidden="true" />
          ) : null}
          {tool.status === 'failed' ? <CircleAlert aria-hidden="true" /> : null}
          <span className={tool.status === 'completed' ? 'sr-only' : undefined}>{label}</span>
        </span>
      </summary>
      {open ? (
        <div className="tool-step-body">
          <div className="tool-step-block">
            <span className="tool-step-label">参数</span>
            <pre className="tool-step-code" data-tool-parameters="" tabIndex={-1}>
              {formatArguments(tool.arguments, parsed)}
            </pre>
          </div>
          {tool.denial === undefined ? null : (
            <p className="tool-step-denial" role="note">
              {denialText(tool.denial)}
            </p>
          )}
          {tool.result !== undefined && tool.result !== '' ? (
            <div className="tool-step-block">
              <span className="tool-step-label">结果</span>
              <pre className="tool-step-code tool-step-code-result">{tool.result}</pre>
            </div>
          ) : null}
        </div>
      ) : null}
    </details>
  );
});
