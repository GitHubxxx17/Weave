// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { McpConfigDialog } from '../src/features/mcp/mcp-config-dialog.js';
import { McpTrustDialog } from '../src/features/mcp/mcp-trust-dialog.js';
import { createMcpReview, diffMcpConfig, mcpHostLabel } from '../src/features/mcp/mcp-review.js';
import {
  mcpServerConfigSchema,
  type McpServerConfig,
  type McpServerRecord,
} from '../src/features/mcp/mcp-types.js';

const remote: McpServerConfig = {
  schemaVersion: 1,
  id: 'remote',
  label: '远程服务',
  transport: 'http',
  url: 'https://mcp.example.com/mcp',
  headers: { authorization: { fromHostEnv: 'REMOTE_MCP_TOKEN' } },
};
const shared = { busy: false, stale: false, onCancel: () => {}, getFallbackFocus: () => null };

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

describe('MCP remote configuration types', () => {
  it('parses a remote service and rejects literal header values', () => {
    expect(mcpServerConfigSchema.safeParse(remote).success).toBe(true);
    expect(
      mcpServerConfigSchema.safeParse({ ...remote, headers: { authorization: 'Bearer x' } })
        .success,
    ).toBe(false);
    expect(mcpServerConfigSchema.safeParse({ ...remote, command: '/bin/sh' }).success).toBe(false);
  });

  it('shows the host of a remote address', () => {
    expect(mcpHostLabel('https://mcp.example.com:8443/path')).toBe('mcp.example.com:8443');
    expect(mcpHostLabel('not a url')).toBe('not a url');
  });

  it('diffs URL and header references between reviews', () => {
    const next: McpServerConfig = {
      ...remote,
      url: 'https://other.example.com/mcp',
      headers: { 'x-api-key': { fromHostEnv: 'KEY' } },
    };
    expect(diffMcpConfig(remote, next).map((change) => change.field)).toEqual(['url', 'headers']);
    expect(diffMcpConfig(remote, remote)).toEqual([]);
  });
});

describe('McpConfigDialog transport select', () => {
  it('opens its list inside the dialog and closes only the list on Escape', () => {
    const onCancel = vi.fn();
    render(
      <McpConfigDialog
        {...shared}
        onCancel={onCancel}
        expectedSequence={1}
        onSave={async () => {}}
      />,
    );
    const transport = screen.getByRole('combobox', { name: '连接方式' });
    fireEvent.click(transport);
    const list = screen.getByRole('listbox', { name: '连接方式' });
    expect(list.closest('[inert]')).toBeNull();
    expect(list.closest('[data-plugin-dialog-portal]')).not.toBeNull();
    fireEvent.keyDown(transport, { key: 'Escape' });
    expect(screen.queryByRole('listbox', { name: '连接方式' })).toBeNull();
    expect(onCancel).not.toHaveBeenCalled();
    fireEvent.keyDown(transport, { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});

describe('McpConfigDialog remote mode', () => {
  it('collects a remote address and header references', async () => {
    const onSave = vi.fn(async () => {});
    render(<McpConfigDialog {...shared} expectedSequence={3} onSave={onSave} />);
    fireEvent.click(screen.getByRole('combobox', { name: '连接方式' }));
    fireEvent.click(screen.getByRole('option', { name: '远程地址（Streamable HTTP）' }));
    expect(screen.queryByLabelText('启动程序')).toBeNull();
    fireEvent.change(screen.getByLabelText('服务 ID'), { target: { value: 'remote' } });
    fireEvent.change(screen.getByLabelText('显示名称'), { target: { value: '远程服务' } });
    fireEvent.change(screen.getByLabelText('服务地址'), {
      target: { value: 'https://mcp.example.com/mcp' },
    });
    fireEvent.click(screen.getByRole('button', { name: '添加请求头引用' }));
    fireEvent.change(screen.getByLabelText('请求头名称 1'), { target: { value: 'Authorization' } });
    fireEvent.change(screen.getByLabelText('宿主变量引用 1'), {
      target: { value: 'REMOTE_MCP_TOKEN' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
    await act(async () => {});
    expect(onSave).toHaveBeenCalledWith(
      {
        schemaVersion: 1,
        id: 'remote',
        label: '远程服务',
        transport: 'http',
        url: 'https://mcp.example.com/mcp',
        headers: { Authorization: { fromHostEnv: 'REMOTE_MCP_TOKEN' } },
      },
      3,
    );
  });

  it('rejects duplicate header names and keeps the transport fixed when editing', async () => {
    const onSave = vi.fn(async () => {});
    const { unmount } = render(
      <McpConfigDialog {...shared} initial={remote} expectedSequence={4} onSave={onSave} />,
    );
    expect((screen.getByRole('combobox', { name: '连接方式' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect((screen.getByLabelText('服务地址') as HTMLInputElement).value).toBe(remote.url);
    fireEvent.click(screen.getByRole('button', { name: '添加请求头引用' }));
    fireEvent.change(screen.getByLabelText('请求头名称 2'), { target: { value: 'Authorization' } });
    fireEvent.change(screen.getByLabelText('宿主变量引用 2'), { target: { value: 'OTHER' } });
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
    await act(async () => {});
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toContain('请求头名称重复');
    unmount();
  });
});

describe('McpTrustDialog remote mode', () => {
  it('reviews the address and header references without credential values', () => {
    const record: McpServerRecord = {
      config: remote,
      configDigest: 'a'.repeat(64),
      enabled: false,
      state: 'untrusted',
      stale: false,
      drainingGenerations: [],
      tools: [],
    };
    render(
      <McpTrustDialog
        {...shared}
        review={createMcpReview(record, 5, 1)}
        onTrust={async () => {}}
      />,
    );
    expect(screen.getByText('https://mcp.example.com/mcp')).toBeTruthy();
    expect(screen.getByText('REMOTE_MCP_TOKEN')).toBeTruthy();
    expect(screen.queryByText('启动参数')).toBeNull();
    expect(document.body.textContent).toContain('连接这个远程服务');
    expect(document.body.textContent).toContain('不显示凭据值');
  });
});
