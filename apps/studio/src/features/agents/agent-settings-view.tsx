import { Bot, FileText, Pencil, Plus, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent, type ReactElement } from 'react';
import {
  createAgent,
  deleteAgent,
  fetchAgentTools,
  fetchAgents,
  updateAgent,
  type AgentDraft,
  type AgentTool,
} from './agent-api.js';
import { FormSelect } from '../form-select/form-select.js';
import type { AgentList, AgentSummary } from './agent-types.js';
import './agent-settings.css';

const reasoningEffortOptions = [
  { value: '', label: '跟随输入框当前选择' },
  { value: 'low', label: '低' },
  { value: 'medium', label: '中' },
  { value: 'high', label: '高' },
] as const;

export interface AgentSettingsProvider {
  readonly id: string;
  readonly label: string;
  readonly defaultModel?: string | undefined;
}

export interface AgentSettingsViewProps {
  /** Active Project, whose `.weave/agents` files are listed read-only. */
  readonly projectId: string;
  readonly providers: readonly AgentSettingsProvider[];
  /** Called after a create, update or delete so other views can reload their Agent list. */
  readonly onChanged?: () => void;
}

interface FormState {
  readonly mode: 'create' | 'edit';
  readonly id: string;
  readonly displayName: string;
  readonly description: string;
  readonly prompt: string;
  readonly allTools: boolean;
  readonly tools: readonly string[];
  /** Comma-separated names or prefix patterns not in the current tool list, such as `mcp_*`. */
  readonly patterns: string;
  readonly provider: string;
  readonly model: string;
  readonly reasoningEffort: string;
}

const emptyForm: FormState = {
  mode: 'create',
  id: '',
  displayName: '',
  description: '',
  prompt: '',
  allTools: true,
  tools: [],
  patterns: '',
  provider: '',
  model: '',
  reasoningEffort: '',
};

const effortLabels: Readonly<Record<string, string>> = { low: '低', medium: '中', high: '高' };

function formFor(agent: AgentSummary, known: ReadonlySet<string>): FormState {
  const listed = agent.tools ?? [];
  return {
    mode: 'edit',
    id: agent.id,
    displayName: agent.displayName,
    description: agent.description,
    prompt: agent.prompt,
    allTools: agent.tools === undefined,
    tools: listed.filter((name) => known.has(name)),
    patterns: listed.filter((name) => !known.has(name)).join(', '),
    provider: agent.provider ?? '',
    model: agent.model ?? '',
    reasoningEffort: agent.reasoningEffort ?? '',
  };
}

function draftOf(form: FormState): AgentDraft {
  const patterns = form.patterns
    .split(/[,\s]+/)
    .map((item) => item.trim())
    .filter((item) => item !== '');
  const tools = [...new Set([...form.tools, ...patterns])];
  return {
    id: form.id.trim(),
    displayName: form.displayName.trim(),
    description: form.description.trim(),
    prompt: form.prompt,
    ...(form.allTools ? {} : { tools }),
    ...(form.provider === '' ? {} : { provider: form.provider }),
    ...(form.provider === '' || form.model.trim() === '' ? {} : { model: form.model.trim() }),
    ...(form.reasoningEffort === '' ? {} : { reasoningEffort: form.reasoningEffort }),
  };
}

function toolsSummary(agent: AgentSummary): string {
  if (agent.tools === undefined) return '全部工具';
  if (agent.tools.length === 0) return '不使用工具';
  return agent.tools.join('、');
}

/** Settings page: user-level Agents (editable) and the active Project's Agent files (read-only). */
export function AgentSettingsView({
  projectId,
  providers,
  onChanged,
}: AgentSettingsViewProps): ReactElement {
  const [list, setList] = useState<AgentList>({ agents: [], invalid: [] });
  const [tools, setTools] = useState<readonly AgentTool[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [form, setForm] = useState<FormState | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);

  const reload = useCallback(async (): Promise<void> => {
    try {
      const [agents, available] = await Promise.all([
        fetchAgents(projectId === '' ? undefined : projectId),
        fetchAgentTools(),
      ]);
      setList(agents);
      setTools(available);
      setLoadError(null);
    } catch (cause: unknown) {
      setLoadError(cause instanceof Error ? cause.message : '读取 Agent 列表失败');
    }
  }, [projectId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const known = new Set(tools.map((tool) => tool.name));
  const update = (patch: Partial<FormState>): void =>
    setForm((current) => (current === null ? current : { ...current, ...patch }));

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (form === null) return;
    setBusy(true);
    setFormError(null);
    try {
      const draft = draftOf(form);
      if (form.mode === 'create') await createAgent(draft);
      else await updateAgent(draft);
      setForm(null);
      await reload();
      onChanged?.();
    } catch (cause: unknown) {
      setFormError(cause instanceof Error ? cause.message : '保存失败');
    } finally {
      setBusy(false);
    }
  }

  async function remove(agentId: string): Promise<void> {
    setBusy(true);
    try {
      await deleteAgent(agentId);
      setConfirmDelete(null);
      if (form?.id === agentId) setForm(null);
      await reload();
      onChanged?.();
    } catch (cause: unknown) {
      setLoadError(cause instanceof Error ? cause.message : '删除失败');
    } finally {
      setBusy(false);
    }
  }

  const overridden = new Set(
    list.agents.filter((agent) => agent.overridesUser === true).map((agent) => agent.id),
  );

  return (
    <div className="agent-settings-view">
      <div className="product-view-heading">
        <div>
          <p>配置</p>
          <h2>Agent</h2>
          <span>自定义 Agent 只能限制可用工具、追加提示词，不会放宽权限模式与审批规则。</span>
        </div>
        <button
          className="primary-button"
          type="button"
          disabled={busy}
          onClick={() => {
            setFormError(null);
            setForm(emptyForm);
          }}
        >
          <Plus aria-hidden="true" />
          新建 Agent
        </button>
      </div>

      {loadError === null ? null : (
        <p className="agent-settings-error" role="alert">
          {loadError}
        </p>
      )}

      <div className="agent-settings-list" aria-label="Agent 列表">
        {list.agents.length === 0 ? (
          <p className="agent-settings-note">
            还没有自定义 Agent。可以在这里新建，或在项目文件夹的 .weave/agents/ 下放置 Markdown
            文件。
          </p>
        ) : null}
        {list.agents.map((agent) => (
          <article className="agent-settings-item" key={`${agent.source}:${agent.id}`}>
            <div className="agent-settings-icon" aria-hidden="true">
              {agent.source === 'project' ? <FileText /> : <Bot />}
            </div>
            <div className="agent-settings-copy">
              <strong>{agent.displayName}</strong>
              <span>
                {agent.id} · {agent.source === 'project' ? `项目 ${agent.path ?? ''}` : '用户'}
              </span>
              {agent.description === '' ? null : <span>{agent.description}</span>}
              <span>工具：{toolsSummary(agent)}</span>
              {agent.provider === undefined ? null : (
                <span>
                  模型：{agent.provider}
                  {agent.model === undefined ? '' : ` / ${agent.model}`}
                  {agent.reasoningEffort === undefined
                    ? ''
                    : ` · 推理强度 ${effortLabels[agent.reasoningEffort] ?? agent.reasoningEffort}`}
                </span>
              )}
              {agent.overridesUser === true ? (
                <span className="agent-settings-warning">
                  此项目文件覆盖了同名的用户级 Agent，在本项目中以项目文件为准。
                </span>
              ) : null}
            </div>
            <div className="agent-settings-actions">
              {agent.source === 'project' ? (
                <span className="agent-settings-badge">只读</span>
              ) : confirmDelete === agent.id ? (
                <>
                  <button
                    className="provider-action-button provider-action-button-danger"
                    type="button"
                    disabled={busy}
                    onClick={() => void remove(agent.id)}
                  >
                    确认删除
                  </button>
                  <button
                    className="provider-action-button"
                    type="button"
                    onClick={() => setConfirmDelete(null)}
                  >
                    取消
                  </button>
                </>
              ) : (
                <>
                  <button
                    className="provider-action-button"
                    type="button"
                    aria-label={`编辑 Agent ${agent.displayName}`}
                    disabled={busy}
                    onClick={() => {
                      setFormError(null);
                      setForm(formFor(agent, known));
                    }}
                  >
                    <Pencil aria-hidden="true" />
                    编辑
                  </button>
                  <button
                    className="provider-action-button provider-action-button-danger"
                    type="button"
                    aria-label={`删除 Agent ${agent.displayName}`}
                    disabled={busy}
                    onClick={() => setConfirmDelete(agent.id)}
                  >
                    <Trash2 aria-hidden="true" />
                    删除
                  </button>
                </>
              )}
            </div>
          </article>
        ))}
      </div>

      {overridden.size > 0 ? (
        <p className="agent-settings-note">
          被项目文件覆盖的用户级 Agent（{[...overridden].join('、')}）在其他项目中仍然生效。
        </p>
      ) : null}

      {list.invalid.length === 0 ? null : (
        <section className="agent-settings-section" aria-label="无法使用的 Agent 文件">
          <h3>无法使用的 Agent 文件</h3>
          <ul className="agent-settings-invalid">
            {list.invalid.map((item) => (
              <li key={item.path}>
                <code>{item.path}</code>
                <span>{item.message}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {form === null ? null : (
        <form
          className="agent-settings-form"
          aria-label={form.mode === 'create' ? '新建 Agent' : `编辑 Agent ${form.id}`}
          onSubmit={(event) => void submit(event)}
        >
          <h3>{form.mode === 'create' ? '新建 Agent' : `编辑 ${form.displayName || form.id}`}</h3>
          <div className="agent-settings-grid">
            <label>
              <span>ID</span>
              <input
                value={form.id}
                disabled={form.mode === 'edit'}
                placeholder="例如 reviewer（小写字母、数字和连字符）"
                onChange={(event) => update({ id: event.target.value })}
                required
              />
            </label>
            <label>
              <span>显示名</span>
              <input
                value={form.displayName}
                placeholder="例如 代码审查员"
                onChange={(event) => update({ displayName: event.target.value })}
                required
              />
            </label>
          </div>
          <label>
            <span>描述</span>
            <input
              value={form.description}
              placeholder="一句话说明用途"
              onChange={(event) => update({ description: event.target.value })}
            />
          </label>
          <label>
            <span>附加提示词</span>
            <textarea
              value={form.prompt}
              rows={5}
              placeholder="追加在默认系统提示词之后"
              onChange={(event) => update({ prompt: event.target.value })}
            />
          </label>
          <fieldset className="agent-settings-tools">
            <legend>可用工具</legend>
            <label className="agent-settings-check">
              <input
                type="radio"
                name="agent-tools-mode"
                checked={form.allTools}
                onChange={() => update({ allTools: true })}
              />
              <span>全部工具（仍受当前权限模式与审批约束）</span>
            </label>
            <label className="agent-settings-check">
              <input
                type="radio"
                name="agent-tools-mode"
                checked={!form.allTools}
                onChange={() => update({ allTools: false })}
              />
              <span>只允许选中的工具</span>
            </label>
            {form.allTools ? null : (
              <>
                <div className="agent-settings-tool-grid" role="group" aria-label="工具白名单">
                  {tools.map((tool) => (
                    <label
                      className="agent-settings-check"
                      key={tool.name}
                      title={tool.description}
                    >
                      <input
                        type="checkbox"
                        checked={form.tools.includes(tool.name)}
                        onChange={(event) =>
                          update({
                            tools: event.target.checked
                              ? [...form.tools, tool.name]
                              : form.tools.filter((name) => name !== tool.name),
                          })
                        }
                      />
                      <code>{tool.name}</code>
                      {tool.readOnly ? <small>只读</small> : null}
                    </label>
                  ))}
                </div>
                <label>
                  <span>其他工具名或前缀（逗号分隔，可用 mcp_* 这类通配）</span>
                  <input
                    value={form.patterns}
                    placeholder="mcp_*"
                    onChange={(event) => update({ patterns: event.target.value })}
                  />
                </label>
              </>
            )}
          </fieldset>
          <div className="agent-settings-grid">
            <label>
              <span>默认模型服务</span>
              <FormSelect
                size="compact"
                className="form-select-soft"
                label="默认模型服务"
                value={form.provider}
                options={[
                  { value: '', label: '跟随输入框当前选择' },
                  ...providers.map((provider) => ({ value: provider.id, label: provider.label })),
                ]}
                onChange={(provider) => update({ provider })}
              />
            </label>
            <label>
              <span>默认模型</span>
              <input
                value={form.model}
                disabled={form.provider === ''}
                placeholder={
                  providers.find((provider) => provider.id === form.provider)?.defaultModel ??
                  '使用服务的默认模型'
                }
                onChange={(event) => update({ model: event.target.value })}
              />
            </label>
            <label>
              <span>推理强度</span>
              <FormSelect
                size="compact"
                className="form-select-soft"
                label="推理强度"
                value={form.reasoningEffort}
                options={reasoningEffortOptions}
                onChange={(reasoningEffort) => update({ reasoningEffort })}
              />
            </label>
          </div>
          {formError === null ? null : (
            <p className="agent-settings-error" role="alert">
              {formError}
            </p>
          )}
          <div className="agent-settings-form-actions">
            <button className="secondary-button" type="button" onClick={() => setForm(null)}>
              取消
            </button>
            <button className="primary-button" type="submit" disabled={busy}>
              保存
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
