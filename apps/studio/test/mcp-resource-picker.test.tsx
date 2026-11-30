// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { McpResourceMenuItem } from '../src/features/mcp/mcp-resource-picker.js';
import type { ExecutionContext } from '../src/features/file-context/execution-context-types.js';

const generation = { id: 1, acceptingRuns: true };
const config = (id: string, label: string) => ({
  schemaVersion: 1 as const,
  id,
  label,
  transport: 'stdio' as const,
  command: '/bin/x',
  args: [],
  cwd: '/w',
  env: {},
});
const record = (id: string, label: string, state: string, resources: unknown[]) => ({
  config: config(id, label),
  configDigest: 'a'.repeat(64),
  enabled: true,
  state,
  stale: false,
  drainingGenerations: [],
  tools: [],
  resources,
});
function mockCatalog(servers: unknown[]) {
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(JSON.stringify({ authoritySequence: 1, generation, servers }), {
          headers: { 'content-type': 'application/json' },
        }),
    ),
  );
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('McpResourceMenuItem', () => {
  it('is disabled with a reason when no connected service lists resources', async () => {
    mockCatalog([
      record('docs', 'Docs', 'untrusted', [{ uri: 'a://1', name: 'One' }]),
      record('empty', 'Empty', 'loaded', []),
    ]);
    render(<McpResourceMenuItem contexts={[]} disabled={false} onAdd={() => {}} />);
    await screen.findByText('没有提供资源的已连接服务');
    expect((screen.getByRole('menuitem') as HTMLButtonElement).disabled).toBe(true);
  });

  it('lists resources of connected services and adds only the service id and URI', async () => {
    mockCatalog([
      record('docs', 'Docs service', 'loaded', [
        { uri: 'file:///a.md', name: 'README' },
        { uri: 'file:///b.md', name: 'Guide' },
      ]),
    ]);
    const onAdd = vi.fn();
    const contexts: ExecutionContext[] = [
      { kind: 'mcp-resource', serverId: 'docs', uri: 'file:///b.md' },
    ];
    render(<McpResourceMenuItem contexts={contexts} disabled={false} onAdd={onAdd} />);
    const trigger = await screen.findByRole('menuitem', { name: /添加 MCP 资源/ });
    await waitFor(() => expect((trigger as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(trigger);
    expect(screen.getByText('Docs service')).toBeTruthy();
    expect(screen.getByText(/第三方服务.*不可信/)).toBeTruthy();
    const guide = screen.getByRole('menuitem', { name: /Guide/ }) as HTMLButtonElement;
    expect(guide.disabled).toBe(true);
    fireEvent.click(screen.getByRole('menuitem', { name: /README/ }));
    expect(onAdd).toHaveBeenCalledWith({
      kind: 'mcp-resource',
      serverId: 'docs',
      uri: 'file:///a.md',
    });
  });

  it('is disabled once four resources are attached and when the catalog cannot be read', async () => {
    mockCatalog([record('docs', 'Docs', 'loaded', [{ uri: 'a://9', name: 'Nine' }])]);
    const four: ExecutionContext[] = [1, 2, 3, 4].map((n) => ({
      kind: 'mcp-resource',
      serverId: 'docs',
      uri: `a://${String(n)}`,
    }));
    const { unmount } = render(
      <McpResourceMenuItem contexts={four} disabled={false} onAdd={() => {}} />,
    );
    await screen.findByText('最多 4 个');
    expect((screen.getByRole('menuitem') as HTMLButtonElement).disabled).toBe(true);
    unmount();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { status: 500 })),
    );
    render(<McpResourceMenuItem contexts={[]} disabled={false} onAdd={() => {}} />);
    await screen.findByText('无法读取 MCP 服务');
  });
});
