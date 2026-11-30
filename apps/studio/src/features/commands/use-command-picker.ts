import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from 'react';

import { fetchCommands } from './command-api.js';
import { useMcpPrompt, type McpPromptController } from './use-mcp-prompt.js';
import { usableCommands, type CommandActions } from './command-actions.js';
import type { PickerCommand, SlashCommand } from './command-types.js';
import {
  expandSlashCommand,
  insertCommand,
  matchCommands,
  pickerCommands,
  resolveInvocation,
  slashQuery,
} from './slash-commands.js';

const noActions: CommandActions = {};

export interface CommandPickerOptions {
  /** The composer's draft. */
  readonly draft: string;
  readonly onSelect?: () => void;
  /** What Studio does for each built-in action; the Server decides which actions exist. */
  readonly actions?: CommandActions;
  /** Tells the user why a draft was not sent, such as an ambiguous command name. */
  readonly onNotice?: (message: string) => void;
  readonly setDraft: (draft: string) => void;
  readonly inputRef: RefObject<HTMLTextAreaElement | null>;
}

/** The slash-command picker over the composer's draft. */
export interface CommandPicker {
  /** Whether the picker is showing. */
  readonly open: boolean;
  /** The commands that fit what was typed after the slash. */
  readonly items: readonly PickerCommand[];
  readonly activeIndex: number;
  setActiveIndex(index: number): void;
  /** Puts a command into the composer. */
  select(command: PickerCommand): void;
  close(): void;
  /** Handles a key while the picker is open; returns whether it took the key. */
  handleKeyDown(event: ReactKeyboardEvent<HTMLTextAreaElement>): boolean;
  /** The parameter form of an MCP prompt command, and what drives it. */
  readonly mcpPrompt: McpPromptController;
  /** The text to send for a draft: a known `/command arguments` is expanded. */
  expand(draft: string): string;
  /**
   * Handles a draft that invokes a built-in action (`/compact`, `/status`) by
   * running it and clearing the draft, or a command name several plugins share
   * by telling the user; returns whether it did, so the caller sends nothing.
   */
  runCommand(draft: string): boolean;
}

/**
 * Drives the slash-command picker. The command list is requested whenever the
 * draft starts with `/` after not doing so, so it is current each time the user
 * opens the picker, and a failed request keeps the last list.
 */
export function useCommandPicker(options: CommandPickerOptions): CommandPicker {
  const { draft, setDraft, inputRef } = options;
  const actions = options.actions ?? noActions;
  const actionNames = Object.keys(actions).join(',');
  const [commands, setCommands] = useState<readonly SlashCommand[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const [dismissedDraft, setDismissedDraft] = useState<string | null>(null);
  const [caretRequest, setCaretRequest] = useState<{ readonly caret: number } | null>(null);

  const query = slashQuery(draft);
  const startsWithSlash = draft.startsWith('/');

  // Requested at mount and again whenever a slash starts the draft, so a
  // command pasted and sent at once is already known.
  useEffect(() => {
    const controller = new AbortController();
    fetchCommands(controller.signal).then(
      (loaded) => {
        if (!controller.signal.aborted) {
          setCommands(loaded);
        }
      },
      () => undefined,
    );
    return () => controller.abort();
  }, []);
  useEffect(() => {
    if (!startsWithSlash) {
      return undefined;
    }
    const controller = new AbortController();
    fetchCommands(controller.signal).then(
      (loaded) => {
        if (!controller.signal.aborted) {
          setCommands(loaded);
        }
      },
      () => undefined,
    );
    return () => controller.abort();
  }, [startsWithSlash]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useLayoutEffect(() => {
    if (caretRequest === null) {
      return;
    }
    const input = inputRef.current;
    input?.focus();
    input?.setSelectionRange(caretRequest.caret, caretRequest.caret);
  }, [caretRequest, inputRef]);

  // Only what Studio can run is offered; `actionNames` stands for `actions`.
  const usable = useMemo(
    () => usableCommands(commands, actions, { mcpPrompts: true }),
    [commands, actionNames],
  );
  const mcpPrompt = useMcpPrompt({
    setDraft,
    inputRef,
    ...(options.onNotice === undefined ? {} : { onNotice: options.onNotice }),
  });
  const items = useMemo(
    () => (query === undefined ? [] : matchCommands(pickerCommands(usable), query)),
    [usable, query],
  );
  const open = items.length > 0 && dismissedDraft !== draft;
  const active = Math.min(activeIndex, Math.max(items.length - 1, 0));

  function select(command: PickerCommand): void {
    if (command.kind === 'action') {
      setDismissedDraft('');
      options.onSelect?.();
      setDraft('');
      actions[command.name]?.('');
      return;
    }
    if (command.source === 'mcp') {
      setDismissedDraft('');
      options.onSelect?.();
      setDraft('');
      mcpPrompt.start(command);
      return;
    }
    const { text, caret } = insertCommand(command);
    setDismissedDraft(text);
    options.onSelect?.();
    setDraft(text);
    setCaretRequest({ caret });
  }

  function handleKeyDown(event: ReactKeyboardEvent<HTMLTextAreaElement>): boolean {
    if (!open || event.nativeEvent.isComposing) {
      return false;
    }
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        setActiveIndex((active + 1) % items.length);
        return true;
      case 'ArrowUp':
        event.preventDefault();
        setActiveIndex((active - 1 + items.length) % items.length);
        return true;
      case 'Tab':
      case 'Enter': {
        if (event.shiftKey) {
          return false;
        }
        const command = items[active];
        if (command === undefined) {
          return false;
        }
        event.preventDefault();
        select(command);
        return true;
      }
      case 'Escape':
        event.preventDefault();
        setDismissedDraft(draft);
        return true;
      default:
        return false;
    }
  }

  return {
    open,
    close: () => setDismissedDraft(draft),
    items,
    activeIndex: active,
    setActiveIndex,
    select,
    handleKeyDown,
    mcpPrompt,
    expand: (text) => expandSlashCommand(text, usable),
    runCommand(text) {
      const invocation = resolveInvocation(text, usable);
      if (invocation.type === 'ambiguous') {
        options.onNotice?.(
          `有多个同名命令 /${invocation.name}，请在选择器里选一条，或输入限定名：${invocation.candidates
            .map((candidate) => `/${candidate.qualifiedName}`)
            .join('、')}`,
        );
        return true;
      }
      if (invocation.type === 'mcp') {
        setDismissedDraft('');
        options.onSelect?.();
        setDraft('');
        mcpPrompt.start(invocation.command);
        return true;
      }
      if (invocation.type !== 'action') return false;
      setDismissedDraft('');
      options.onSelect?.();
      setDraft('');
      actions[invocation.command.name]?.(invocation.args);
      return true;
    },
  };
}
