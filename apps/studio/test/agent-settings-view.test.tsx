// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentSettingsView } from '../src/features/agents/agent-settings-view.js';
import { filterSettingsCategories } from '../src/app/settings-categories.js';

const digest = 'a'.repeat(64);
const userAgent = {
  id: 'reviewer',
  displayName: '审查员',
  description: '只读审查',
  prompt: '严格审查。',
  tools: ['read_file', 'mcp_*'],
  source: 'user',
  digest,
};
const projectAgent = {
  id: 'docs',
  displayName: '文档助手',
  description: '',
  prompt: '写文档',
  tools: ['read_file'],
  source: 'project',
  path: '.weave/agents/docs.md',
  digest,
  overridesUser: true,
};

interface Call {
  readonly url: string;
  readonly method: string;
  readonly body?: unknown;
}

describe('Agent settings', () => {
  const calls: Call[] = [];
  let agents: unknown[] = [];
  beforeEach(() => {
    calls.length = 0;
    agents = [projectAgent, userAgent];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        const method = init?.method ?? 'GET';
        calls.push({
          url,
          method,
          ...(typeof init?.body === 'string' ? { body: JSON.parse(init.body) as unknown } : {}),
        });
        if (url.startsWith('/agents/tools'))
          return Response.json({
            tools: [
              { name: 'edit_file', description: 'Edit', readOnly: false },
              { name: 'read_file', description: 'Read', readOnly: true },
            ],
          });
        if (url.startsWith('/agents'))
          return Response.json({
            agents,
            invalid: [{ path: '.weave/agents/bad.md', message: '未知字段：toolz' }],
          });
        if (method === 'DELETE') return new Response(null, { status: 204 });
        if (
          method === 'POST' &&
          url === '/settings/agents' &&
          (calls.at(-1)?.body as { id?: string })?.id === 'reviewer'
        )
          return Response.json(
            { error: { code: 'agent-exists', message: 'Agent "reviewer" 已存在' } },
            { status: 409 },
          );
        return Response.json({ agent: {} }, { status: method === 'POST' ? 201 : 200 });
      }),
    );
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('is a searchable settings category', () => {
    expect(filterSettingsCategories('白名单').map((category) => category.id)).toContain('agents');
    expect(filterSettingsCategories('Agent').map((category) => category.id)).toContain('agents');
  });

  it('lists user Agents as editable and project files as read-only with their path', async () => {
    render(<AgentSettingsView projectId="p1" providers={[]} />);
    await screen.findByText('审查员');
    expect(calls[0]?.url).toBe('/agents?projectId=p1');
    const list = screen.getByLabelText('Agent 列表');
    const project = within(list).getByText('文档助手').closest('article')!;
    expect(project.textContent).toContain('项目 .weave/agents/docs.md');
    expect(project.textContent).toContain('只读');
    expect(project.textContent).toContain('覆盖了同名的用户级 Agent');
    expect(within(project as HTMLElement).queryByRole('button')).toBeNull();
    expect(screen.getByRole('button', { name: '编辑 Agent 审查员' })).toBeTruthy();
    expect(screen.getByText('未知字段：toolz')).toBeTruthy();
  });

  it('creates an Agent with a whitelist from the current tools plus a prefix pattern', async () => {
    const onChanged = vi.fn();
    render(
      <AgentSettingsView
        projectId=""
        providers={[{ id: 'p', label: 'Provider P', defaultModel: 'm1' }]}
        onChanged={onChanged}
      />,
    );
    await screen.findByText('审查员');
    fireEvent.click(screen.getByRole('button', { name: '新建 Agent' }));
    const form = screen.getByRole('form', { name: '新建 Agent' });
    fireEvent.change(within(form).getByPlaceholderText(/例如 reviewer/), {
      target: { value: 'planner' },
    });
    fireEvent.change(within(form).getByPlaceholderText('例如 代码审查员'), {
      target: { value: '规划' },
    });
    fireEvent.change(within(form).getByPlaceholderText('追加在默认系统提示词之后'), {
      target: { value: '先列计划。' },
    });
    fireEvent.click(within(form).getByLabelText('只允许选中的工具'));
    const whitelist = within(form).getByRole('group', { name: '工具白名单' });
    fireEvent.click(
      within(whitelist).getByText('read_file').closest('label')!.querySelector('input')!,
    );
    fireEvent.change(within(form).getByPlaceholderText('mcp_*'), { target: { value: 'mcp_*' } });
    fireEvent.click(within(form).getByRole('combobox', { name: '默认模型服务' }));
    fireEvent.click(screen.getByRole('option', { name: 'Provider P' }));
    fireEvent.click(within(form).getByRole('button', { name: '保存' }));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    const post = calls.find((call) => call.method === 'POST')!;
    expect(post.url).toBe('/settings/agents');
    expect(post.body).toEqual({
      id: 'planner',
      displayName: '规划',
      description: '',
      prompt: '先列计划。',
      tools: ['read_file', 'mcp_*'],
      provider: 'p',
    });
  });

  it('edits with the stored values, keeping patterns that are not current tools', async () => {
    render(<AgentSettingsView projectId="" providers={[]} />);
    fireEvent.click(await screen.findByRole('button', { name: '编辑 Agent 审查员' }));
    const form = screen.getByRole('form', { name: '编辑 Agent reviewer' });
    expect((within(form).getByPlaceholderText(/例如 reviewer/) as HTMLInputElement).disabled).toBe(
      true,
    );
    expect((within(form).getByPlaceholderText('mcp_*') as HTMLInputElement).value).toBe('mcp_*');
    fireEvent.click(within(form).getByLabelText(/全部工具/));
    fireEvent.click(within(form).getByRole('button', { name: '保存' }));
    await waitFor(() => expect(calls.some((call) => call.method === 'PUT')).toBe(true));
    const put = calls.find((call) => call.method === 'PUT')!;
    expect(put.url).toBe('/settings/agents/reviewer');
    expect(put.body).not.toHaveProperty('tools');
  });

  it('asks before deleting and shows Server errors', async () => {
    render(<AgentSettingsView projectId="" providers={[]} />);
    fireEvent.click(await screen.findByRole('button', { name: '删除 Agent 审查员' }));
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: '确认删除' }));
    await waitFor(() =>
      expect(calls.find((call) => call.method === 'DELETE')?.url).toBe('/settings/agents/reviewer'),
    );

    fireEvent.click(screen.getByRole('button', { name: '新建 Agent' }));
    const form = screen.getByRole('form', { name: '新建 Agent' });
    fireEvent.change(within(form).getByPlaceholderText(/例如 reviewer/), {
      target: { value: 'reviewer' },
    });
    fireEvent.change(within(form).getByPlaceholderText('例如 代码审查员'), {
      target: { value: 'x' },
    });
    fireEvent.click(within(form).getByRole('button', { name: '保存' }));
    expect(await within(form).findByRole('alert')).toHaveProperty(
      'textContent',
      'Agent "reviewer" 已存在',
    );
  });
});
