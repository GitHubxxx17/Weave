// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HookSettingsView } from '../src/app/hook-settings-view.js';
import { filterSettingsCategories, settingsCategories } from '../src/app/settings-categories.js';

const fetchMock = vi.fn();

const existing = {
  id: 'h1',
  name: '保护文件',
  event: 'preToolUse',
  matcher: 'write_*',
  command: './check.sh',
  timeoutSeconds: 10,
  onError: 'allow',
  enabled: true,
};

let hooks: (typeof existing)[] = [];
const calls: { method: string; path: string; body: unknown }[] = [];

beforeEach(() => {
  hooks = [existing];
  calls.length = 0;
  fetchMock.mockImplementation((input: string, init?: RequestInit) => {
    const url = new URL(input, 'http://localhost');
    const method = init?.method ?? 'GET';
    const body = init?.body === undefined ? undefined : (JSON.parse(String(init.body)) as unknown);
    calls.push({ method, path: url.pathname, body });
    if (method === 'GET') return Promise.resolve(Response.json({ hooks }));
    if (url.pathname.endsWith('/test'))
      return Promise.resolve(
        Response.json({
          input: {},
          exitCode: 2,
          timedOut: false,
          durationMs: 12,
          stdout: '',
          stderr: '不允许写入',
          truncated: false,
          outcome: 'blocked',
          reason: '不允许写入',
        }),
      );
    if (method === 'POST') {
      const created = { ...(body as object), id: 'h2' } as typeof existing;
      hooks = [...hooks, created];
      return Promise.resolve(Response.json(created, { status: 201 }));
    }
    if (method === 'PUT') {
      const updated = { ...(body as object), id: 'h1' } as typeof existing;
      hooks = [updated];
      return Promise.resolve(Response.json(updated));
    }
    hooks = [];
    return Promise.resolve(Response.json({ deleted: true }));
  });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  cleanup();
  fetchMock.mockReset();
  vi.unstubAllGlobals();
});

describe('hook settings page', () => {
  it('registers the 钩子 category and matches its keywords', () => {
    expect(settingsCategories.find(({ id }) => id === 'hooks')).toMatchObject({
      label: '钩子',
      available: true,
    });
    expect(filterSettingsCategories('hook').map(({ id }) => id)).toEqual(['hooks']);
  });

  it('lists Hooks, warns that they run with the user permissions, and toggles one', async () => {
    render(<HookSettingsView />);
    expect(await screen.findByText('保护文件')).toBeTruthy();
    expect(screen.getByText(/Hook 以你的用户权限运行命令/)).toBeTruthy();
    expect(screen.getByText('工具调用前')).toBeTruthy();
    expect(screen.getByText('工具 write_*')).toBeTruthy();

    fireEvent.click(screen.getByLabelText('启用 保护文件'));
    await waitFor(() => expect(calls.some((call) => call.method === 'PUT')).toBe(true));
    expect(calls.find((call) => call.method === 'PUT')).toMatchObject({
      path: '/settings/hooks/h1',
      body: { name: '保护文件', enabled: false },
    });
  });

  it('adds a Hook from the form and validates the timeout', async () => {
    render(<HookSettingsView />);
    await screen.findByText('保护文件');
    fireEvent.click(screen.getByRole('button', { name: '添加钩子' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('名称'), { target: { value: '密码检查' } });
    fireEvent.change(within(dialog).getByLabelText('命令'), { target: { value: 'echo ok' } });
    fireEvent.change(within(dialog).getByLabelText('超时秒数'), { target: { value: '99' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '保存' }));
    expect(await within(dialog).findByText(/1 到 60/)).toBeTruthy();
    expect(calls.some((call) => call.method === 'POST')).toBe(false);

    fireEvent.change(within(dialog).getByLabelText('超时秒数'), { target: { value: '30' } });
    fireEvent.change(within(dialog).getByLabelText('工具名匹配'), { target: { value: 'git_*' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '保存' }));
    await waitFor(() => expect(calls.some((call) => call.method === 'POST')).toBe(true));
    expect(calls.find((call) => call.method === 'POST')?.body).toEqual({
      name: '密码检查',
      event: 'preToolUse',
      matcher: 'git_*',
      command: 'echo ok',
      timeoutSeconds: 30,
      onError: 'allow',
      enabled: true,
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await screen.findByText('密码检查')).toBeTruthy();
  });

  it('edits and deletes with a confirmation step', async () => {
    render(<HookSettingsView />);
    await screen.findByText('保护文件');
    fireEvent.click(screen.getByLabelText('编辑 保护文件'));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('名称'), { target: { value: '改名了' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '保存' }));
    expect(await screen.findByText('改名了')).toBeTruthy();

    fireEvent.click(screen.getByLabelText('删除 改名了'));
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: '确认删除' }));
    await waitFor(() => expect(calls.some((call) => call.method === 'DELETE')).toBe(true));
    expect(await screen.findByText(/还没有钩子/)).toBeTruthy();
  });

  it('shows the trial run result with exit code, output and verdict', async () => {
    render(<HookSettingsView />);
    await screen.findByText('保护文件');
    fireEvent.click(screen.getByLabelText('试运行 保护文件'));
    const result = await screen.findByLabelText('试运行结果');
    expect(result.textContent).toContain('退出码 2');
    expect(result.textContent).toContain('会阻止动作');
    expect(result.textContent).toContain('不允许写入');
    expect(calls.find((call) => call.path.endsWith('/test'))).toMatchObject({
      method: 'POST',
      path: '/settings/hooks/h1/test',
    });
  });

  it('reports a local-only refusal from the Server', async () => {
    fetchMock.mockImplementation((_input: string, init?: RequestInit) =>
      Promise.resolve(
        (init?.method ?? 'GET') === 'GET'
          ? Response.json({ hooks: [existing] })
          : Response.json(
              { error: { code: 'user-hook-local-only', message: '钩子只能在这台电脑上修改' } },
              { status: 403 },
            ),
      ),
    );
    render(<HookSettingsView />);
    await screen.findByText('保护文件');
    fireEvent.click(screen.getByLabelText('启用 保护文件'));
    expect((await screen.findByRole('alert')).textContent).toContain('只能在这台电脑上修改');
  });
});
