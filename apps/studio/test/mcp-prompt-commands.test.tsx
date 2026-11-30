// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { usableCommands } from '../src/features/commands/command-actions.js';
import { commandSchema, type SlashCommand } from '../src/features/commands/command-types.js';
import { CommandPickerList } from '../src/features/commands/command-picker-list.js';
import { McpPromptFormView } from '../src/features/commands/mcp-prompt-form.js';
import { mcpPromptDraft } from '../src/features/commands/mcp-prompt-api.js';
import {
  expandSlashCommand,
  pickerCommands,
  resolveInvocation,
} from '../src/features/commands/slash-commands.js';
import { useCommandPicker } from '../src/features/commands/use-command-picker.js';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const mcp = (
  name: string,
  serverId = 'docs',
  args: NonNullable<SlashCommand['mcp']>['arguments'] = [],
  over: Partial<SlashCommand> = {},
): SlashCommand => ({
  name,
  qualifiedName: `${serverId}:${name}`,
  title: `MCP ${name}`,
  source: 'mcp',
  kind: 'prompt',
  mcp: { serverId, promptName: name, arguments: args },
  ...over,
});
const summarize = mcp('summarize', 'docs', [
  { name: 'topic', description: '要总结的主题', required: true },
  { name: 'style' },
]);
const review: SlashCommand = {
  name: 'review',
  qualifiedName: 'review',
  title: '审查',
  prompt: '审查：$ARGUMENTS',
  source: 'builtin',
  kind: 'prompt',
};
const plugin = (name: string): SlashCommand => ({
  name,
  qualifiedName: `kit:${name}`,
  title: `插件 ${name}`,
  prompt: `做 ${name}`,
  source: 'plugin',
  kind: 'prompt',
  pluginId: 'kit',
});
const json = (payload: unknown, status = 200): Response =>
  new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });

describe('MCP prompt commands in the unified list', () => {
  it('parses the listing and keeps them out of the picker without a handler path', () => {
    expect(commandSchema.safeParse(summarize).success).toBe(true);
    expect(usableCommands([summarize], {}, {}).length).toBe(0);
    expect(usableCommands([summarize], {}, { mcpPrompts: true })).toEqual([summarize]);
  });

  it('resolves like plugin commands: built-ins first, a unique bare name, qualified names', () => {
    const list = [review, summarize, plugin('recap')];
    expect(resolveInvocation('/summarize', list)).toMatchObject({ type: 'mcp' });
    expect(resolveInvocation('/docs:summarize', list)).toMatchObject({ type: 'mcp' });
    expect(resolveInvocation('/review x', list)).toMatchObject({ type: 'prompt' });
    expect(resolveInvocation('/recap', list)).toMatchObject({ type: 'prompt' });
    const clash = [summarize, mcp('summarize', 'wiki'), plugin('summarize')];
    expect(resolveInvocation('/summarize', clash)).toMatchObject({
      type: 'ambiguous',
      candidates: expect.arrayContaining([
        expect.objectContaining({ qualifiedName: 'wiki:summarize' }),
      ]),
    });
    expect(resolveInvocation('/wiki:summarize', clash)).toMatchObject({
      type: 'mcp',
      command: { qualifiedName: 'wiki:summarize' },
    });
  });

  it('keeps a prompt that shares a built-in name reachable only by its qualified name', () => {
    const shadowed = mcp('review', 'docs', [], { shadowed: true });
    expect(resolveInvocation('/review', [review, shadowed])).toMatchObject({ type: 'prompt' });
    expect(resolveInvocation('/docs:review', [review, shadowed])).toMatchObject({ type: 'mcp' });
    expect(pickerCommands([review, shadowed]).map((item) => item.label)).toEqual([
      'review',
      'docs:review',
    ]);
  });

  it('never expands an MCP command into sendable text by itself', () => {
    expect(expandSlashCommand('/summarize topic', [summarize])).toBe('/summarize topic');
  });

  it('shows an MCP badge and the service that provides a shared name', () => {
    const items = pickerCommands([summarize, mcp('summarize', 'wiki')]);
    render(
      <CommandPickerList commands={items} activeIndex={0} onSelect={() => {}} onHover={() => {}} />,
    );
    expect(screen.getAllByText('MCP')).toHaveLength(2);
    expect(screen.getByText('/docs:summarize')).toBeTruthy();
    expect(screen.getByText(/这是 wiki 提供的/)).toBeTruthy();
  });
});

describe('MCP prompt arguments form and draft insertion', () => {
  function harness(draft: string, commands: readonly SlashCommand[], promptResponse?: Response) {
    const setDraft = vi.fn();
    const onNotice = vi.fn();
    const fetchMock = vi.fn(async (input: RequestInfo | URL) =>
      String(input).endsWith('/commands')
        ? json({ commands })
        : promptResponse !== undefined
          ? promptResponse.clone()
          : json({ error: { code: 'x', message: 'unexpected' } }, 500),
    );
    vi.stubGlobal('fetch', fetchMock);
    const hook = renderHook(() =>
      useCommandPicker({ draft, setDraft, inputRef: { current: null }, actions: {}, onNotice }),
    );
    return { ...hook, setDraft, onNotice, fetchMock };
  }
  const promptCalls = (fetchMock: ReturnType<typeof vi.fn>) =>
    fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/mcp/prompts/get'));
  const result = {
    serverId: 'docs',
    name: 'summarize',
    serverLabel: 'Docs service',
    messages: [
      { role: 'user', parts: [{ type: 'text', text: '请总结 tides。' }] },
      { role: 'assistant', parts: [{ type: 'other', kind: 'image' }] },
    ],
  };

  it('lists the command, opens a form with required arguments marked, and fills the draft', async () => {
    const {
      result: picker,
      setDraft,
      fetchMock,
    } = harness('/summ', [review, summarize], json(result));
    await waitFor(() => expect(picker.current.open).toBe(true));
    expect(picker.current.items.map((item) => item.name)).toEqual(['summarize']);
    act(() => picker.current.select(picker.current.items[0]!));
    expect(setDraft).toHaveBeenLastCalledWith('');
    expect(picker.current.mcpPrompt.form?.command.qualifiedName).toBe('docs:summarize');
    expect(promptCalls(fetchMock)).toHaveLength(0);

    const view = render(<McpPromptFormView controller={picker.current.mcpPrompt} />);
    expect(screen.getByRole('group', { name: 'MCP 提示词参数' })).toBeTruthy();
    expect(view.container.querySelectorAll('[aria-label="必填"]')).toHaveLength(1);
    expect(screen.getByText('要总结的主题')).toBeTruthy();
    expect(screen.getByText(/第三方 MCP 服务/)).toBeTruthy();

    // A required argument left empty is not sent.
    act(() => picker.current.mcpPrompt.submit());
    expect(picker.current.mcpPrompt.form?.error).toContain('topic');
    expect(promptCalls(fetchMock)).toHaveLength(0);

    act(() => picker.current.mcpPrompt.setValue('topic', 'tides'));
    act(() => picker.current.mcpPrompt.submit());
    await waitFor(() => expect(promptCalls(fetchMock)).toHaveLength(1));
    expect(JSON.parse(String(promptCalls(fetchMock)[0]![1]!.body))).toEqual({
      serverId: 'docs',
      name: 'summarize',
      arguments: { topic: 'tides' },
    });
    await waitFor(() => expect(picker.current.mcpPrompt.form).toBeUndefined());
    const inserted = setDraft.mock.calls.at(-1)![0] as string;
    expect(inserted).toContain('来自 MCP 服务「Docs service」的提示词 summarize');
    expect(inserted).toContain('请总结 tides。');
    expect(inserted).toContain('[assistant] [非文本内容：image]');
  });

  it('runs a prompt without arguments at once and never sends anything', async () => {
    const plain = mcp('plain');
    const {
      result: picker,
      setDraft,
      fetchMock,
    } = harness(
      '/plain',
      [plain],
      json({
        ...result,
        name: 'plain',
        messages: [{ role: 'user', parts: [{ type: 'text', text: 'Plain.' }] }],
      }),
    );
    await waitFor(() => expect(picker.current.open).toBe(true));
    act(() => picker.current.select(picker.current.items[0]!));
    await waitFor(() => expect(promptCalls(fetchMock)).toHaveLength(1));
    expect(picker.current.mcpPrompt.form).toBeUndefined();
    await waitFor(() => expect(setDraft.mock.calls.at(-1)![0]).toContain('Plain.'));
  });

  it('enter on a typed bare name opens the form instead of sending the text', async () => {
    const { result: picker, setDraft } = harness('/summarize', [summarize]);
    await waitFor(() => expect(picker.current.items.length).toBe(1));
    let handled = false;
    act(() => {
      handled = picker.current.runCommand('/summarize');
    });
    expect(handled).toBe(true);
    expect(setDraft).toHaveBeenCalledWith('');
    expect(picker.current.mcpPrompt.form?.command.name).toBe('summarize');
  });

  it('shows a service failure in the form and keeps it open for a retry or cancel', async () => {
    const { result: picker, setDraft } = harness(
      '/summ',
      [summarize],
      json(
        {
          error: {
            code: 'mcp-prompt-unavailable',
            message: 'The MCP service is not trusted and connected.',
          },
        },
        404,
      ),
    );
    await waitFor(() => expect(picker.current.open).toBe(true));
    act(() => picker.current.select(picker.current.items[0]!));
    act(() => picker.current.mcpPrompt.setValue('topic', 'tides'));
    act(() => picker.current.mcpPrompt.submit());
    await waitFor(() => expect(picker.current.mcpPrompt.form?.error).toContain('not trusted'));
    expect(picker.current.mcpPrompt.form?.busy).toBe(false);
    act(() => picker.current.mcpPrompt.cancel());
    expect(picker.current.mcpPrompt.form).toBeUndefined();
    expect(setDraft).not.toHaveBeenCalledWith(expect.stringContaining('来自 MCP'));
  });

  it('reports only the type of content that is not text', () => {
    expect(
      mcpPromptDraft({
        ...result,
        messages: [{ role: 'user', parts: [{ type: 'other', kind: 'resource' }] }],
      }),
    ).toContain('[非文本内容：resource]');
  });

  it('submits with Enter or the button, never as a form submit that the composer would catch', async () => {
    const { result: picker } = harness('/summ', [summarize], json(result));
    await waitFor(() => expect(picker.current.open).toBe(true));
    act(() => picker.current.select(picker.current.items[0]!));
    const sent = vi.fn();
    const view = render(
      <form onSubmit={sent}>
        <McpPromptFormView controller={picker.current.mcpPrompt} />
      </form>,
    );
    expect(view.container.querySelectorAll('form')).toHaveLength(1);
    fireEvent.keyDown(screen.getAllByRole('textbox')[0]!, { key: 'Enter' });
    expect(picker.current.mcpPrompt.form?.error).toContain('topic');
    fireEvent.click(screen.getByRole('button', { name: '插入输入框' }));
    expect(sent).not.toHaveBeenCalled();
  });
});
