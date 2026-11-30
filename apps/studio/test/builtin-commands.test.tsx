// @vitest-environment jsdom
import { act, cleanup, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { usableCommands } from '../src/features/commands/command-actions.js';
import { compactSession } from '../src/features/commands/compact-api.js';
import { CommandApiError } from '../src/features/commands/command-api.js';
import { CommandPickerList } from '../src/features/commands/command-picker-list.js';
import type { SlashCommand } from '../src/features/commands/command-types.js';
import {
  expandSlashCommand,
  matchCommands,
  pickerCommands,
  resolveInvocation,
} from '../src/features/commands/slash-commands.js';
import { StatusCard, buildStatusRows } from '../src/features/commands/status-card.js';
import { useBuiltinCommands } from '../src/features/commands/use-builtin-commands.js';
import { useCommandPicker } from '../src/features/commands/use-command-picker.js';
import type {
  ContextBreakdown,
  SessionCompaction,
} from '../src/features/workspace/workspace-types.js';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const action = (name: string): SlashCommand => ({
  name,
  qualifiedName: name,
  title: `内置 ${name}`,
  source: 'builtin',
  kind: 'action',
});
const review: SlashCommand = {
  name: 'review',
  qualifiedName: 'review',
  title: '审查当前改动',
  prompt: '请审查：$ARGUMENTS',
  source: 'builtin',
  kind: 'prompt',
};
const plugin = (
  name: string,
  pluginId = 'kit',
  over: Partial<SlashCommand> = {},
): SlashCommand => ({
  name,
  qualifiedName: `${pluginId}:${name}`,
  title: `插件 ${name}`,
  prompt: `做 ${name}（${pluginId}）：$ARGUMENTS`,
  source: 'plugin',
  kind: 'prompt',
  pluginId,
  ...over,
});
const builtins = [action('compact'), action('status'), review];

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const knownActions = { compact: vi.fn(), status: vi.fn() };

describe('usable commands', () => {
  it('drops an action Studio has no function for and keeps prompts', () => {
    const listed = [action('compact'), action('reload'), review, plugin('recap')];
    expect(usableCommands(listed, knownActions).map((entry) => entry.name)).toEqual([
      'compact',
      'review',
      'recap',
    ]);
  });

  it('does not run an action that a plugin lists', () => {
    const fake = { ...action('compact'), source: 'plugin' as const, pluginId: 'kit' };
    expect(usableCommands([fake], knownActions)).toEqual([]);
  });
});

describe('picker labels and ordering', () => {
  it('shows the qualified name for a shared or shadowed plugin name only', () => {
    const entries = pickerCommands([
      ...builtins,
      plugin('review', 'mine', { shadowed: true }),
      plugin('sum', 'kit-a'),
      plugin('sum', 'kit-b'),
      plugin('recap'),
    ]);
    expect(entries.map((entry) => entry.label)).toEqual([
      'compact',
      'status',
      'review',
      'mine:review',
      'kit-a:sum',
      'kit-b:sum',
      'recap',
    ]);
  });

  it('keeps built-ins ahead of plugin commands for any query', () => {
    const entries = pickerCommands([plugin('co'), ...builtins, plugin('recap')]);
    expect(matchCommands(entries, '').map((entry) => entry.name)).toEqual([
      'compact',
      'status',
      'review',
      'co',
      'recap',
    ]);
    // `co` is a prefix of both, but the built-in still sorts first.
    expect(matchCommands(entries, 'co').map((entry) => entry.name)).toEqual(['compact', 'co']);
  });

  it('finds a plugin command by its qualified name', () => {
    const entries = pickerCommands([plugin('sum', 'kit-a'), plugin('sum', 'kit-b')]);
    expect(matchCommands(entries, 'kit-b:').map((entry) => entry.qualifiedName)).toEqual([
      'kit-b:sum',
    ]);
  });

  it('marks built-ins, shadowed and shared commands, and passes the pressed one on', () => {
    const onSelect = vi.fn();
    const items = pickerCommands([
      action('status'),
      plugin('status', 'mine', { shadowed: true }),
      plugin('sum', 'kit-a'),
      plugin('sum', 'kit-b'),
    ]);
    render(
      <CommandPickerList commands={items} activeIndex={0} onSelect={onSelect} onHover={() => {}} />,
    );
    const options = screen.getAllByRole('option');
    expect(options).toHaveLength(4);
    expect(options[0]?.textContent).toContain('内置');
    expect(options[1]?.textContent).toContain('/mine:status');
    expect(options[1]?.textContent).toContain('与内置命令 /status 重名，只能用 /mine:status 调用');
    expect(options[2]?.textContent).toContain('/kit-a:sum');
    expect(options[2]?.textContent).toContain('有多个同名命令');
    expect(options[3]?.textContent).toContain('/kit-b:sum');
    expect(new Set(options.map((option) => option.id)).size).toBe(4);
    options[1]!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    expect(onSelect).toHaveBeenCalledWith(
      expect.objectContaining({ qualifiedName: 'mine:status' }),
    );
  });
});

describe('resolveInvocation', () => {
  const listed = [
    ...builtins,
    plugin('review', 'mine', { shadowed: true }),
    plugin('sum', 'kit-a'),
    plugin('sum', 'kit-b'),
    plugin('recap'),
  ];

  it('prefers a built-in over a plugin command of the same name', () => {
    expect(resolveInvocation('/review 并发', listed)).toMatchObject({
      type: 'prompt',
      command: { source: 'builtin' },
      args: '并发',
    });
    expect(resolveInvocation(' /status  now ', listed)).toMatchObject({
      type: 'action',
      command: { name: 'status' },
      args: 'now',
    });
  });

  it('reaches a shadowed command only by its qualified name', () => {
    expect(resolveInvocation('/mine:review', listed)).toMatchObject({
      type: 'prompt',
      command: { pluginId: 'mine' },
    });
  });

  it('takes the only plugin command with a bare name', () => {
    expect(resolveInvocation('/recap 今天', listed)).toMatchObject({
      type: 'prompt',
      command: { qualifiedName: 'kit:recap' },
      args: '今天',
    });
  });

  it('reports several plugin commands with one bare name and resolves each qualified name', () => {
    expect(resolveInvocation('/sum', listed)).toMatchObject({
      type: 'ambiguous',
      name: 'sum',
      candidates: [{ pluginId: 'kit-a' }, { pluginId: 'kit-b' }],
    });
    expect(resolveInvocation('/kit-b:sum x', listed)).toMatchObject({
      type: 'prompt',
      command: { pluginId: 'kit-b' },
    });
  });

  it('does not know unlisted names or plain text', () => {
    expect(resolveInvocation('/unknown', listed)).toEqual({ type: 'none' });
    expect(resolveInvocation('compact', listed)).toEqual({ type: 'none' });
  });

  it('expands only prompt commands', () => {
    expect(expandSlashCommand('/kit-a:sum 登录页', listed)).toBe('做 sum（kit-a）：登录页');
    expect(expandSlashCommand('/sum 登录页', listed)).toBe('/sum 登录页');
    expect(expandSlashCommand('/compact', listed)).toBe('/compact');
  });
});

describe('useCommandPicker with built-ins', () => {
  function setup(draft: string, commands: readonly SlashCommand[] = builtins) {
    const setDraft = vi.fn();
    const compact = vi.fn();
    const status = vi.fn();
    const onNotice = vi.fn();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ commands })));
    const { result } = renderHook(() =>
      useCommandPicker({
        draft,
        setDraft,
        inputRef: { current: null },
        actions: { compact, status },
        onNotice,
      }),
    );
    return { result, setDraft, compact, status, onNotice };
  }

  it('opens on a bare slash only once the Server list has arrived', async () => {
    const { result } = setup('/');
    expect(result.current.open).toBe(false);
    await waitFor(() => expect(result.current.open).toBe(true));
    expect(result.current.items.map((item) => item.name)).toEqual(['compact', 'status', 'review']);
  });

  it('does not list an action Studio cannot run', async () => {
    const { result } = setup('/', [...builtins, action('reload')]);
    await waitFor(() => expect(result.current.open).toBe(true));
    expect(result.current.items.map((item) => item.name)).toEqual(['compact', 'status', 'review']);
  });

  it('runs a selected action directly and clears the draft', async () => {
    const { result, setDraft, compact } = setup('/comp');
    await waitFor(() => expect(result.current.open).toBe(true));
    act(() => result.current.select(result.current.items[0]!));
    expect(compact).toHaveBeenCalledWith('');
    expect(setDraft).toHaveBeenCalledWith('');
  });

  it('runs a typed action on send and leaves other drafts alone', async () => {
    const { result, setDraft, status, compact } = setup('/');
    await waitFor(() => expect(result.current.open).toBe(true));
    let handled = false;
    act(() => {
      handled = result.current.runCommand('/status');
    });
    expect(handled).toBe(true);
    expect(status).toHaveBeenCalledWith('');
    expect(setDraft).toHaveBeenCalledWith('');
    expect(result.current.runCommand('/recap 今天')).toBe(false);
    expect(result.current.runCommand('/review 并发')).toBe(false);
    expect(result.current.runCommand('普通消息')).toBe(false);
    expect(compact).not.toHaveBeenCalled();
  });

  it('refuses a bare name shared by several plugins and keeps the draft', async () => {
    const { result, setDraft, onNotice } = setup('/', [
      ...builtins,
      plugin('sum', 'kit-a'),
      plugin('sum', 'kit-b'),
    ]);
    await waitFor(() => expect(result.current.open).toBe(true));
    let handled = false;
    act(() => {
      handled = result.current.runCommand('/sum 今天');
    });
    expect(handled).toBe(true);
    expect(setDraft).not.toHaveBeenCalled();
    expect(onNotice).toHaveBeenCalledWith(expect.stringContaining('有多个同名命令 /sum'));
    expect(onNotice).toHaveBeenCalledWith(expect.stringContaining('/kit-a:sum、/kit-b:sum'));
  });
});

describe('compact client', () => {
  const compacted = {
    status: 'compacted',
    compaction: {
      compactionId: 'c1',
      trigger: 'manual',
      coveredThroughMessageId: 'm1',
      coveredThroughSequence: 3,
      provider: 'mock',
      model: 'm',
      tokensBefore: 9000,
      tokensAfter: 1200,
    },
  };

  it('posts the model choice as JSON and parses the result', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(compacted));
    vi.stubGlobal('fetch', fetchMock);
    await expect(
      compactSession('s 1', { provider: 'mock', model: 'm', reasoningEffort: 'low' }),
    ).resolves.toEqual(compacted);
    expect(fetchMock).toHaveBeenCalledWith('/sessions/s%201/compact', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: 'mock', model: 'm', reasoningEffort: 'low' }),
    });
  });

  it('parses a skipped result', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(jsonResponse({ status: 'skipped', reason: 'nothing-to-compact' })),
    );
    await expect(compactSession('s', { provider: 'p', model: 'm' })).resolves.toEqual({
      status: 'skipped',
      reason: 'nothing-to-compact',
    });
  });

  it('surfaces the Server reason for a busy Session', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          jsonResponse(
            { error: { code: 'execution-busy', message: '会话有正在运行或排队中的执行' } },
            409,
          ),
        ),
    );
    await expect(compactSession('s', { provider: 'p', model: 'm' })).rejects.toMatchObject({
      code: 'execution-busy',
      status: 409,
      message: '会话有正在运行或排队中的执行',
    });
  });

  it('rejects a malformed response', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ status: 'weird' })));
    await expect(compactSession('s', { provider: 'p', model: 'm' })).rejects.toBeInstanceOf(
      CommandApiError,
    );
  });
});

const context: ContextBreakdown = {
  windowTokens: 128_000,
  sentTokens: 108_000,
  ratio: 0.84,
  trimmed: false,
  categories: {
    system: 1,
    tools: 1,
    userMessages: 1,
    assistantText: 1,
    assistantReasoning: 0,
    toolCalls: 0,
    toolResults: 0,
    skeleton: 0,
  },
};
const compaction: SessionCompaction = {
  compactionId: 'c1',
  sequence: 9,
  occurredAt: '2026-11-30T08:30:00.000Z',
  trigger: 'auto',
  summary: 's',
  coveredThroughMessageId: 'm',
  coveredThroughSequence: 3,
  provider: 'p',
  model: 'm',
  tokensBefore: 138_000,
  tokensAfter: 102_000,
};

describe('/status card', () => {
  const base = {
    modelLabel: '本地演示 · weave-local-demo',
    reasoningLabel: '中',
    permissionLabel: '常规',
    context,
    compaction,
    runStatusLabel: '已完成',
    queuedCount: 2,
    folderPath: '/work/proj',
    memoryAccess: '项目：读写 · 用户：只读',
    formatTime: () => '14:07',
  };

  it('lists model, permission, context, compaction, run state, folder and memory access', () => {
    const rows = Object.fromEntries(buildStatusRows(base).map((row) => [row.label, row.value]));
    expect(rows['模型']).toBe('本地演示 · weave-local-demo · 推理强度 中');
    expect(rows['权限模式']).toBe('常规');
    expect(rows['上下文占用']).toContain('108k / 128k');
    expect(rows['上下文占用']).toContain('84%');
    expect(rows['最近一次压缩']).toBe('14:07 · 自动 · 138k → 102k tokens');
    expect(rows['运行状态']).toBe('已完成 · 排队 2 个');
    expect(rows['项目文件夹']).toBe('/work/proj');
    expect(rows['记忆访问']).toBe('项目：读写 · 用户：只读');
    expect(rows['Agent']).toBe('Weave Agent');
    const custom = Object.fromEntries(
      buildStatusRows({ ...base, agentLabel: '审查员' }).map((row) => [row.label, row.value]),
    );
    expect(custom['Agent']).toBe('审查员');
  });

  it('says so when there is nothing to report yet', () => {
    const rows = Object.fromEntries(
      buildStatusRows({
        ...base,
        reasoningLabel: undefined,
        context: undefined,
        compaction: undefined,
        folderPath: undefined,
      }).map((row) => [row.label, row.value]),
    );
    expect(rows['模型']).toBe('本地演示 · weave-local-demo');
    expect(rows['上下文占用']).toBe('尚无请求记录');
    expect(rows['最近一次压缩']).toBe('尚未压缩');
    expect(rows['项目文件夹']).toBe('未选择');
  });

  it('renders a dismissible card', () => {
    const onClose = vi.fn();
    render(<StatusCard rows={buildStatusRows(base)} onClose={onClose} />);
    expect(screen.getByRole('region', { name: '会话状态' }).textContent).toContain('项目文件夹');
    screen.getByRole('button', { name: '关闭状态卡' }).click();
    expect(onClose).toHaveBeenCalled();
  });
});

describe('useBuiltinCommands', () => {
  const options = (fetchMock: ReturnType<typeof vi.fn>) => {
    vi.stubGlobal('fetch', fetchMock);
    const onNotice = vi.fn();
    const reloadSession = vi.fn().mockResolvedValue(undefined);
    const getContext = () => ({
      sessionId: 's1',
      projectId: 'p1',
      provider: 'mock',
      model: 'm',
      reasoningEffort: undefined,
      modelLabel: 'M',
      reasoningLabel: undefined,
      permissionLabel: '常规',
      context: undefined,
      compaction: undefined,
      runStatusLabel: '就绪',
      queuedCount: 0,
      folderPath: undefined,
      formatTime: () => '',
    });
    return { onNotice, reloadSession, getContext };
  };

  it('/compact calls the Server, reloads the Session and reports the result', async () => {
    const o = options(
      vi.fn().mockResolvedValue(
        jsonResponse({
          status: 'compacted',
          compaction: {
            compactionId: 'c',
            trigger: 'manual',
            coveredThroughMessageId: 'm',
            coveredThroughSequence: 2,
            provider: 'mock',
            model: 'm',
            tokensBefore: 9000,
            tokensAfter: 1200,
          },
        }),
      ),
    );
    const { result } = renderHook(() => useBuiltinCommands(o));
    await act(async () => {
      result.current.actions.compact?.('');
    });
    expect(o.reloadSession).toHaveBeenCalledWith('p1', 's1');
    expect(o.onNotice).toHaveBeenCalledWith('已压缩更早的对话：9k → 1.2k tokens');
    expect(result.current.isCompacting('s1')).toBe(false);
  });

  it('/compact shows the busy reason from the Server and does not reload', async () => {
    const o = options(
      vi
        .fn()
        .mockResolvedValue(
          jsonResponse(
            { error: { code: 'execution-busy', message: '会话有正在运行或排队中的执行' } },
            409,
          ),
        ),
    );
    const { result } = renderHook(() => useBuiltinCommands(o));
    await act(async () => {
      result.current.actions.compact?.('');
    });
    expect(o.onNotice).toHaveBeenCalledWith('会话有正在运行或排队中的执行');
    expect(o.reloadSession).not.toHaveBeenCalled();
  });

  it('/status shows a local card without calling the compact route', async () => {
    const fetchMock = vi.fn().mockImplementation((url: string) =>
      Promise.resolve(
        jsonResponse(
          url.includes('scope=user') || !url.includes('project')
            ? {
                scope: { kind: 'user' },
                level: 'read-only',
                settingRevision: 1,
              }
            : {
                scope: { kind: 'project', projectId: 'p1' },
                level: 'read-write',
                settingRevision: 1,
              },
        ),
      ),
    );
    const o = options(fetchMock);
    const { result } = renderHook(() => useBuiltinCommands(o));
    await act(async () => {
      result.current.actions.status?.('');
    });
    const rows = result.current.statusFor('s1');
    expect(rows?.find((row) => row.label === '模型')?.value).toBe('M');
    expect(rows?.find((row) => row.label === '记忆访问')?.value).toMatch(/^项目：.+ · 用户：.+$/);
    expect(result.current.statusFor('other')).toBeUndefined();
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/compact'))).toBe(false);
    act(() => result.current.closeStatus());
    expect(result.current.statusFor('s1')).toBeUndefined();
  });
});
