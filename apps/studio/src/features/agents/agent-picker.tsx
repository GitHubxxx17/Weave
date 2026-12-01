import { Bot, Check, ChevronDown, FileText } from 'lucide-react';
import type { ReactElement } from 'react';
import { defaultAgentId, defaultAgentLabel, type AgentSummary } from './agent-types.js';
import './agents.css';

export interface AgentPickerProps {
  readonly agents: readonly AgentSummary[];
  readonly selectedId: string;
  readonly open: boolean;
  readonly disabled?: boolean;
  readonly onToggle: () => void;
  readonly onSelect: (agentId: string) => void;
}

function sourceLabel(agent: AgentSummary): string {
  if (agent.source === 'project')
    return agent.overridesUser === true
      ? `项目 ${agent.path ?? ''}（覆盖同名用户 Agent）`
      : `项目 ${agent.path ?? ''}`;
  return '用户';
}

function toolsLabel(agent: AgentSummary): string {
  if (agent.tools === undefined) return '全部工具';
  if (agent.tools.length === 0) return '不使用工具';
  return `${agent.tools.length} 个工具`;
}

/** The composer's Agent menu, beside the permission mode. */
export function AgentPicker({
  agents,
  selectedId,
  open,
  disabled = false,
  onToggle,
  onSelect,
}: AgentPickerProps): ReactElement {
  const selected = agents.find((agent) => agent.id === selectedId);
  return (
    <div className={`menu-anchor${open ? ' menu-anchor-open' : ''}`}>
      <button
        className="permission-button agent-button"
        type="button"
        aria-expanded={open}
        aria-label={`Agent：${selected?.displayName ?? defaultAgentLabel}`}
        title={selected?.displayName ?? defaultAgentLabel}
        disabled={disabled}
        onClick={onToggle}
      >
        <Bot aria-hidden="true" />
        <span className="agent-button-label">{selected?.displayName ?? defaultAgentLabel}</span>
        <ChevronDown aria-hidden="true" />
      </button>
      {open ? (
        <div className="popup-menu popup-menu-composer agent-menu" role="menu" aria-label="Agent">
          <button type="button" role="menuitem" onClick={() => onSelect(defaultAgentId)}>
            <span className="menu-icon">
              <Bot aria-hidden="true" />
            </span>
            <span className="provider-menu-copy">
              <strong>{defaultAgentLabel}</strong>
              <small>默认 Agent，可使用当前权限模式下的全部工具</small>
            </span>
            {selectedId === defaultAgentId ? (
              <Check className="menu-check" aria-hidden="true" />
            ) : null}
          </button>
          {agents.length === 0 ? null : <div className="menu-divider" role="separator" />}
          {agents.map((agent) => (
            <button
              type="button"
              role="menuitem"
              key={agent.id}
              title={agent.description === '' ? undefined : agent.description}
              onClick={() => onSelect(agent.id)}
            >
              <span className="menu-icon">
                {agent.source === 'project' ? (
                  <FileText aria-hidden="true" />
                ) : (
                  <Bot aria-hidden="true" />
                )}
              </span>
              <span className="provider-menu-copy">
                <strong>{agent.displayName}</strong>
                <small>
                  {toolsLabel(agent)} · {sourceLabel(agent)}
                </small>
              </span>
              {selectedId === agent.id ? <Check className="menu-check" aria-hidden="true" /> : null}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
