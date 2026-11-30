// @vitest-environment jsdom
import { act, cleanup, render, renderHook, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { builtinInvocation, pickerCommands } from '../src/features/commands/builtin-commands.js';
import { compactSession } from '../src/features/commands/compact-api.js';
import { CommandApiError } from '../src/features/commands/command-api.js';
import { CommandPickerList } from '../src/features/commands/command-picker-list.js';
import type { SlashCommand } from '../src/features/commands/command-types.js';
import { matchCommands } from '../src/features/commands/slash-commands.js';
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

const plugin = (name: string): SlashCommand => ({
  name,
  title: `插件 ${name}`,
  prompt: `做 ${name}`,
  pluginId: 'kit',
});

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('picker ordering and conflicts', () => {
  it('lists built-ins first and flags a same-named plugin command as a conflict', () => {
    const entries = pickerCommands([plugin('review'), plugin('status')]);
    expect(entries.map((entry) => [entry.name, entry.builtin, entry.conflict])).toEqual([
      ['compact', true, undefined],
      ['status', true, undefined],
      ['review', undefined, undefined],
      ['status', undefined, true],
    ]);
  });

  it('keeps built-ins ahead of plugin commands for any query', () => {
    const entries = pickerCommands([plugin('co'), plugin('recap')]);
    expect(matchCommands(entries, '').map((entry) => entry.name)).toEqual([
      'compact',
      'status',
      'co',
      'recap',
    ]);
    // `co` is a prefix of both, but the built-in still sorts first.
    expect(matchCommands(entries, 'co').map((entry) => entry.name)).toEqual(['compact', 'co']);
  });

  it('marks built-ins and conflicts in the list and ignores a press on a conflict', () => {
    const onSelect = vi.fn();
    const items = pickerCommands([plugin('status')]);
    render(
      <CommandPickerList commands={items} activeIndex={0} onSelect={onSelect} onHover={() => {}} />,
    );
    const options = screen.getAllByRole('option');
    expect(options).toHaveLength(3);
    expect(options[0]?.textContent).toContain('内置');
    expect(options[2]?.textContent).toContain('与内置命令 /status 重名');
    expect(options[2]?.getAttribute('aria-disabled')).toBe('true');
    expect(new Set(options.map((option) => option.id)).size).toBe(3);
    options[2]!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    expect(onSelect).not.toHaveBeenCalled();
    options[0]!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ name: 'compact' }));
  });

  it('recognizes only known built-ins, with or without arguments', () => {
    expect(builtinInvocation('/compact')?.command.name).toBe('compact');
    expect(builtinInvocation(' /status  now ')).toMatchObject({
      command: { name: 'status' },
      args: 'now',
    });
    expect(builtinInvocation('/recap')).toBeUndefined();
    expect(builtinInvocation('compact')).toBeUndefined();
  });
});

describe('useCommandPicker with built-ins', () => {
  function setup(draft: string) {
    const setDraft = vi.fn();
    const onBuiltin = vi.fn();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ commands: [] })));
    const { result } = renderHook(() =>
      useCommandPicker({
        draft,
        setDraft,
        inputRef: { current: null },
        onBuiltin,
      }),
    );
    return { result, setDraft, onBuiltin };
  }

  it('opens on a bare slash with the built-ins even before plugin commands load', () => {
    const { result } = setup('/');
    expect(result.current.open).toBe(true);
    expect(result.current.items.map((item) => item.name)).toEqual(['compact', 'status']);
  });

  it('runs a selected built-in directly and clears the draft', () => {
    const { result, setDraft, onBuiltin } = setup('/comp');
    act(() => result.current.select(result.current.items[0]!));
    expect(onBuiltin).toHaveBeenCalledWith(expect.objectContaining({ name: 'compact' }), '');
    expect(setDraft).toHaveBeenCalledWith('');
  });

  it('runs a typed built-in on send and leaves other drafts alone', () => {
    const { result, setDraft, onBuiltin } = setup('');
    let handled = false;
    act(() => {
      handled = result.current.runBuiltin('/status');
    });
    expect(handled).toBe(true);
    expect(onBuiltin).toHaveBeenCalledWith(expect.objectContaining({ name: 'status' }), '');
    expect(setDraft).toHaveBeenCalledWith('');
    onBuiltin.mockClear();
    expect(result.current.runBuiltin('/recap 今天')).toBe(false);
    expect(result.current.runBuiltin('普通消息')).toBe(false);
    expect(onBuiltin).not.toHaveBeenCalled();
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
      result.current.run({ name: 'compact', title: '', description: '' }, '');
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
      result.current.run({ name: 'compact', title: '', description: '' }, '');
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
      result.current.run({ name: 'status', title: '', description: '' }, '');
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
