import { Pencil, Play, Plus, RefreshCw, Trash2, X } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent, type ReactElement } from 'react';

import {
  createHook,
  deleteHook,
  hookEvents,
  HookApiError,
  hookTimeoutRange,
  listHooks,
  trialRunHook,
  updateHook,
  type HookEvent,
  type HookTrialResult,
  type UserHook,
  type UserHookDraft,
} from '../features/hooks/hook-api.js';
import { FormSelect } from '../features/form-select/form-select.js';

const eventInfo: Readonly<
  Record<HookEvent, { readonly label: string; readonly hint: string; readonly tool: boolean }>
> = {
  agentSpawn: { label: '会话开始', hint: '会话第一轮开始前运行，只观察', tool: false },
  userPromptSubmit: {
    label: '提交消息',
    hint: '消息受理前运行。退出码 2 拒绝消息，标准输出作为附加上下文',
    tool: false,
  },
  preToolUse: {
    label: '工具调用前',
    hint: '工具执行前、审批前运行。退出码 2 阻止这次调用',
    tool: true,
  },
  postToolUse: { label: '工具调用后', hint: '工具执行后运行，只观察', tool: true },
  stop: { label: '回合结束', hint: '一轮结束后运行，只观察', tool: false },
};

const eventOptions = hookEvents.map((value) => ({ value, label: eventInfo[value].label }));
const onErrorOptions = [
  { value: 'allow', label: '放行并记录警告' },
  { value: 'block', label: '当作退出码 2 处理' },
];

const emptyDraft: UserHookDraft = {
  name: '',
  event: 'preToolUse',
  command: '',
  timeoutSeconds: hookTimeoutRange.default,
  onError: 'allow',
  enabled: true,
};

type FormState = {
  readonly id: string | null;
  readonly draft: UserHookDraft;
  readonly timeout: string;
};

function messageOf(error: unknown): string {
  if (error instanceof HookApiError) return error.message;
  return '钩子服务暂时不可用';
}

function describeOutcome(result: HookTrialResult): string {
  if (result.outcome === 'ok') return '通过';
  if (result.outcome === 'blocked') return '会阻止动作';
  return '失败，但会放行';
}

/** The Hook list, its edit form and the trial run, on the settings page. */
export function HookSettingsView(): ReactElement {
  const [hooks, setHooks] = useState<readonly UserHook[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [form, setForm] = useState<FormState | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [trial, setTrial] = useState<{
    readonly id: string;
    readonly result: HookTrialResult | 'running' | string;
  } | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoadError(null);
    listHooks(controller.signal).then(
      (list) => {
        if (!controller.signal.aborted) setHooks(list);
      },
      (error: unknown) => {
        if (!controller.signal.aborted) setLoadError(messageOf(error));
      },
    );
    return () => controller.abort();
  }, [reloadKey]);

  const refresh = useCallback(() => setReloadKey((key) => key + 1), []);

  const openForm = (hook?: UserHook): void => {
    setFormError(null);
    setForm(
      hook === undefined
        ? { id: null, draft: emptyDraft, timeout: String(hookTimeoutRange.default) }
        : {
            id: hook.id,
            draft: {
              name: hook.name,
              event: hook.event,
              ...(hook.matcher === undefined ? {} : { matcher: hook.matcher }),
              command: hook.command,
              timeoutSeconds: hook.timeoutSeconds,
              onError: hook.onError,
              enabled: hook.enabled,
            },
            timeout: String(hook.timeoutSeconds),
          },
    );
  };

  const patchDraft = (patch: Partial<UserHookDraft>): void =>
    setForm((current) =>
      current === null ? current : { ...current, draft: { ...current.draft, ...patch } },
    );

  const save = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (form === null) return;
    const timeoutSeconds = Number(form.timeout);
    if (form.draft.name.trim() === '') return setFormError('请填写名称');
    if (form.draft.command.trim() === '') return setFormError('请填写要运行的命令');
    if (
      !Number.isInteger(timeoutSeconds) ||
      timeoutSeconds < hookTimeoutRange.min ||
      timeoutSeconds > hookTimeoutRange.max
    )
      return setFormError(
        `超时需要是 ${hookTimeoutRange.min} 到 ${hookTimeoutRange.max} 之间的整数秒`,
      );
    const matcher = form.draft.matcher?.trim();
    const draft: UserHookDraft = {
      ...form.draft,
      name: form.draft.name.trim(),
      command: form.draft.command.trim(),
      timeoutSeconds,
      ...(eventInfo[form.draft.event].tool && matcher !== undefined && matcher !== ''
        ? { matcher }
        : {}),
    };
    if (!eventInfo[draft.event].tool) delete (draft as { matcher?: string }).matcher;
    setSaving(true);
    setFormError(null);
    try {
      if (form.id === null) await createHook(draft);
      else await updateHook(form.id, draft);
      setForm(null);
      refresh();
    } catch (error: unknown) {
      setFormError(messageOf(error));
    } finally {
      setSaving(false);
    }
  };

  const toggle = async (hook: UserHook): Promise<void> => {
    setNotice(null);
    const { id: _id, ...rest } = hook;
    void _id;
    try {
      await updateHook(hook.id, { ...rest, enabled: !hook.enabled });
      refresh();
    } catch (error: unknown) {
      setNotice(messageOf(error));
    }
  };

  const remove = async (id: string): Promise<void> => {
    setNotice(null);
    try {
      await deleteHook(id);
      setConfirmDelete(null);
      refresh();
    } catch (error: unknown) {
      setNotice(messageOf(error));
    }
  };

  const runTrial = async (id: string): Promise<void> => {
    setTrial({ id, result: 'running' });
    try {
      setTrial({ id, result: await trialRunHook(id) });
    } catch (error: unknown) {
      setTrial({ id, result: messageOf(error) });
    }
  };

  return (
    <div className="hook-settings-view">
      <div className="product-view-heading">
        <div>
          <p>配置</p>
          <h2>钩子</h2>
          <span>在对话的关键时刻运行你自己的命令，例如提交消息前检查内容、工具调用前拦截。</span>
        </div>
        <div className="hook-settings-actions">
          <button className="secondary-button" type="button" onClick={refresh}>
            <RefreshCw aria-hidden="true" />
            刷新
          </button>
          <button className="primary-button" type="button" onClick={() => openForm()}>
            <Plus aria-hidden="true" />
            添加钩子
          </button>
        </div>
      </div>

      <p className="hook-settings-warning" role="note">
        Hook 以你的用户权限运行命令，所有权限模式下都会运行（包括完全访问）。只添加你信任的命令。
      </p>

      {notice === null ? null : (
        <p className="hook-settings-status hook-settings-status-error" role="alert">
          {notice}
        </p>
      )}
      {loadError === null ? null : (
        <p className="hook-settings-status hook-settings-status-error" role="alert">
          {loadError}
        </p>
      )}
      {hooks === null && loadError === null ? (
        <p className="hook-settings-status" role="status">
          正在读取钩子…
        </p>
      ) : null}
      {hooks !== null && hooks.length === 0 ? (
        <p className="hook-settings-status">还没有钩子。点击“添加钩子”创建第一个。</p>
      ) : null}

      <ul className="hook-settings-list">
        {(hooks ?? []).map((hook) => (
          <li key={hook.id} className="hook-settings-item" data-enabled={hook.enabled}>
            <div className="hook-settings-item-main">
              <div className="hook-settings-item-copy">
                <strong>{hook.name}</strong>
                <span className="hook-settings-tags">
                  <span className="hook-settings-tag">{eventInfo[hook.event].label}</span>
                  {hook.matcher === undefined ? null : (
                    <span className="hook-settings-tag">工具 {hook.matcher}</span>
                  )}
                  <span className="hook-settings-tag">{hook.timeoutSeconds} 秒</span>
                  {hook.onError === 'block' ? (
                    <span className="hook-settings-tag">出错时阻止</span>
                  ) : null}
                </span>
                <code className="hook-settings-command">{hook.command}</code>
              </div>
              <div className="hook-settings-item-actions">
                <label className="provider-checkbox-field">
                  <input
                    type="checkbox"
                    checked={hook.enabled}
                    aria-label={`启用 ${hook.name}`}
                    onChange={() => void toggle(hook)}
                  />
                  <span>启用</span>
                </label>
                <button
                  className="secondary-button"
                  type="button"
                  aria-label={`试运行 ${hook.name}`}
                  onClick={() => void runTrial(hook.id)}
                  disabled={trial?.id === hook.id && trial.result === 'running'}
                >
                  <Play aria-hidden="true" />
                  试运行
                </button>
                <button
                  className="secondary-button"
                  type="button"
                  aria-label={`编辑 ${hook.name}`}
                  onClick={() => openForm(hook)}
                >
                  <Pencil aria-hidden="true" />
                  编辑
                </button>
                {confirmDelete === hook.id ? (
                  <>
                    <button
                      className="danger-button"
                      type="button"
                      onClick={() => void remove(hook.id)}
                    >
                      确认删除
                    </button>
                    <button
                      className="secondary-button"
                      type="button"
                      onClick={() => setConfirmDelete(null)}
                    >
                      取消
                    </button>
                  </>
                ) : (
                  <button
                    className="secondary-button"
                    type="button"
                    aria-label={`删除 ${hook.name}`}
                    onClick={() => setConfirmDelete(hook.id)}
                  >
                    <Trash2 aria-hidden="true" />
                    删除
                  </button>
                )}
              </div>
            </div>
            {trial?.id !== hook.id ? null : typeof trial.result === 'string' ? (
              <p className="hook-settings-trial" role="status">
                {trial.result === 'running' ? '正在运行…' : trial.result}
              </p>
            ) : (
              <div className="hook-settings-trial" role="status" aria-label="试运行结果">
                <p>
                  <strong>退出码 {trial.result.exitCode ?? '无'}</strong>
                  <span>
                    {trial.result.timedOut ? '已超时 · ' : ''}
                    {trial.result.durationMs} 毫秒 · {describeOutcome(trial.result)}
                  </span>
                </p>
                {trial.result.spawnError === undefined ? null : (
                  <p className="hook-settings-trial-error">无法启动：{trial.result.spawnError}</p>
                )}
                <span className="hook-settings-trial-label">标准输出</span>
                <pre>{trial.result.stdout === '' ? '（空）' : trial.result.stdout}</pre>
                <span className="hook-settings-trial-label">标准错误</span>
                <pre>{trial.result.stderr === '' ? '（空）' : trial.result.stderr}</pre>
                {trial.result.truncated ? <p>输出过长，已截断。</p> : null}
                <p className="hook-settings-trial-note">使用示例输入试运行，不会影响任何会话。</p>
              </div>
            )}
          </li>
        ))}
      </ul>

      {form === null ? null : (
        <div
          className="dialog-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !saving) setForm(null);
          }}
        >
          <section
            className="project-dialog provider-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="hook-dialog-title"
          >
            <header className="project-dialog-header">
              <div>
                <p>钩子</p>
                <h2 id="hook-dialog-title">{form.id === null ? '添加钩子' : '编辑钩子'}</h2>
              </div>
              <button
                className="icon-button"
                type="button"
                aria-label="关闭钩子表单"
                onClick={() => setForm(null)}
                disabled={saving}
              >
                <X aria-hidden="true" />
              </button>
            </header>
            <form className="project-dialog-form" onSubmit={(event) => void save(event)}>
              <label className="provider-form-field">
                <span>名称</span>
                <input
                  aria-label="名称"
                  value={form.draft.name}
                  onChange={(event) => patchDraft({ name: event.target.value })}
                  placeholder="例如 保护敏感文件"
                  maxLength={80}
                  autoFocus
                />
              </label>
              <label className="provider-form-field">
                <span>事件</span>
                <FormSelect
                  label="事件"
                  value={form.draft.event}
                  placeholder="选择事件"
                  options={eventOptions}
                  onChange={(value) => patchDraft({ event: value as HookEvent })}
                />
              </label>
              <p className="project-dialog-note">{eventInfo[form.draft.event].hint}</p>
              {eventInfo[form.draft.event].tool ? (
                <label className="provider-form-field">
                  <span>工具名匹配（可选）</span>
                  <input
                    aria-label="工具名匹配"
                    value={form.draft.matcher ?? ''}
                    onChange={(event) =>
                      patchDraft(
                        event.target.value === ''
                          ? { matcher: undefined }
                          : { matcher: event.target.value },
                      )
                    }
                    placeholder="例如 write_file 或 git_*；留空匹配全部工具"
                    maxLength={200}
                  />
                </label>
              ) : null}
              <label className="provider-form-field">
                <span>命令</span>
                <textarea
                  aria-label="命令"
                  className="hook-settings-command-input"
                  value={form.draft.command}
                  onChange={(event) => patchDraft({ command: event.target.value })}
                  placeholder="例如 ./scripts/check.sh"
                  rows={3}
                  maxLength={4096}
                />
              </label>
              <div className="provider-form-grid">
                <label className="provider-form-field">
                  <span>超时（秒）</span>
                  <input
                    aria-label="超时秒数"
                    inputMode="numeric"
                    value={form.timeout}
                    onChange={(event) =>
                      setForm((current) =>
                        current === null ? current : { ...current, timeout: event.target.value },
                      )
                    }
                  />
                </label>
                <label className="provider-form-field">
                  <span>出错或超时时</span>
                  <FormSelect
                    label="出错或超时时"
                    value={form.draft.onError}
                    placeholder="选择处理方式"
                    options={onErrorOptions}
                    onChange={(value) =>
                      patchDraft({ onError: value === 'block' ? 'block' : 'allow' })
                    }
                  />
                </label>
              </div>
              <label className="provider-checkbox-field">
                <input
                  type="checkbox"
                  checked={form.draft.enabled}
                  onChange={(event) => patchDraft({ enabled: event.target.checked })}
                />
                <span>启用</span>
              </label>
              <p className="project-dialog-note">
                Hook 以你的用户权限运行命令。环境变量里不含密钥，命令通过标准输入收到事件 JSON。
              </p>
              {formError === null ? null : (
                <p className="provider-form-error" role="alert">
                  {formError}
                </p>
              )}
              <footer className="project-dialog-actions">
                <button
                  className="secondary-button"
                  type="button"
                  onClick={() => setForm(null)}
                  disabled={saving}
                >
                  取消
                </button>
                <button className="primary-button" type="submit" disabled={saving}>
                  {saving ? '保存中…' : '保存'}
                </button>
              </footer>
            </form>
          </section>
        </div>
      )}
    </div>
  );
}
