// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';

import { TerminalPanel } from '../src/features/panel/terminal-panel.js';

const mocks = vi.hoisted(() => {
  const inputListeners: Array<(data: string) => void> = [];
  const selectionListeners: Array<() => void> = [];
  const keyHandlers: Array<(event: KeyboardEvent) => boolean> = [];
  const fakeTerminal = {
    cols: 80,
    rows: 24,
    loadAddon: vi.fn(),
    open: vi.fn(),
    write: vi.fn(),
    dispose: vi.fn(),
    hasSelection: vi.fn(() => false),
    getSelection: vi.fn(() => ''),
    attachCustomKeyEventHandler: vi.fn((handler: (event: KeyboardEvent) => boolean) => {
      mocks.keyHandlers.push(handler);
    }),
    onSelectionChange: vi.fn((listener: () => void) => {
      mocks.selectionListeners.push(listener);
      return { dispose: vi.fn() };
    }),
    onData: vi.fn((listener: (data: string) => void) => {
      inputListeners.push(listener);
      return { dispose: vi.fn() };
    }),
  };
  return { fakeTerminal, inputListeners, selectionListeners, keyHandlers };
});

vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    constructor() {
      return mocks.fakeTerminal;
    }
  },
}));
vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class {
    fit(): void {}
  },
}));

beforeEach(() => {
  mocks.inputListeners.length = 0;
  mocks.selectionListeners.length = 0;
  mocks.keyHandlers.length = 0;
  mocks.fakeTerminal.hasSelection.mockReturnValue(false);
  mocks.fakeTerminal.write.mockClear();
  globalThis.ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  } as unknown as typeof ResizeObserver;
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, 'weaveDesktop');
  vi.clearAllMocks();
});

function installBridge() {
  let dataListener: ((payload: { id: string; data: string }) => void) | undefined;
  const bridge = {
    create: vi.fn(async () => ({ id: 'term-1' })),
    write: vi.fn(),
    resize: vi.fn(),
    dispose: vi.fn(),
    onData: vi.fn((listener: (payload: { id: string; data: string }) => void) => {
      dataListener = listener;
      return () => undefined;
    }),
    onExit: vi.fn(() => () => undefined),
  };
  window.weaveDesktop = { isDesktop: true, serverUrl: 'http://127.0.0.1:1', terminal: bridge };
  return { bridge, emitData: (data: string) => dataListener?.({ id: 'term-1', data }) };
}

describe('TerminalPanel', () => {
  it('starts a pty in the project folder and bridges input and output', async () => {
    const { bridge, emitData } = installBridge();

    render(<TerminalPanel cwd="/Users/me/project" />);

    await waitFor(() =>
      expect(bridge.create).toHaveBeenCalledWith({ cwd: '/Users/me/project', cols: 80, rows: 24 }),
    );

    act(() => emitData('已连接\r\n'));
    expect(mocks.fakeTerminal.write).toHaveBeenCalledWith('已连接\r\n');

    act(() => mocks.inputListeners[0]?.('ls\r'));
    expect(bridge.write).toHaveBeenCalledWith('term-1', 'ls\r');
  });

  it('shows a desktop-only notice when the terminal bridge is absent', () => {
    render(<TerminalPanel cwd={undefined} />);
    expect(screen.getByText('终端仅在桌面端可用')).toBeTruthy();
  });

  describe('send to chat', () => {
    async function mount(onSend: (block: string) => void) {
      installBridge();
      render(<TerminalPanel cwd="/p" onSendToChat={onSend} />);
      await waitFor(() => expect(mocks.selectionListeners.length).toBe(1));
    }
    function select(text: string) {
      mocks.fakeTerminal.hasSelection.mockReturnValue(text !== '');
      mocks.fakeTerminal.getSelection.mockReturnValue(text);
      act(() => mocks.selectionListeners[0]?.());
    }

    it('shows the button only while there is a selection', async () => {
      await mount(vi.fn());
      expect(screen.queryByText('发送到对话')).toBeNull();
      select('hello');
      expect(screen.getByText('发送到对话')).toBeTruthy();
      select('');
      expect(screen.queryByText('发送到对话')).toBeNull();
    });

    it('sends the formatted selection when the button is clicked', async () => {
      const onSend = vi.fn();
      await mount(onSend);
      select('echo hello  \nhello');
      act(() => screen.getByText('发送到对话').click());
      expect(onSend).toHaveBeenCalledWith('终端输出（/p）：\n```text\necho hello\nhello\n```');
    });

    it('hides the entry when no handler is provided', async () => {
      installBridge();
      render(<TerminalPanel cwd="/p" />);
      await waitFor(() => expect(mocks.selectionListeners.length).toBe(1));
      select('hello');
      expect(screen.queryByText('发送到对话')).toBeNull();
    });

    it('sends on the shortcut and swallows the key, ignores other keys', async () => {
      const onSend = vi.fn();
      await mount(onSend);
      select('hello');
      const handler = mocks.keyHandlers[0]!;
      const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
      const init = { key: 'L', shiftKey: true, metaKey: isMac, ctrlKey: !isMac, cancelable: true };
      expect(handler(new KeyboardEvent('keydown', init))).toBe(false);
      expect(onSend).toHaveBeenCalledTimes(1);
      expect(handler(new KeyboardEvent('keydown', { ...init, shiftKey: false }))).toBe(true);
      expect(handler(new KeyboardEvent('keydown', { ...init, key: 'k' }))).toBe(true);
      expect(onSend).toHaveBeenCalledTimes(1);
    });

    it('does nothing on the shortcut without a selection', async () => {
      const onSend = vi.fn();
      await mount(onSend);
      const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
      mocks.keyHandlers[0]!(
        new KeyboardEvent('keydown', { key: 'L', shiftKey: true, metaKey: isMac, ctrlKey: !isMac }),
      );
      expect(onSend).not.toHaveBeenCalled();
    });
  });
});
