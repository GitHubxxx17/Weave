import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from 'react';

import { fetchCommands } from './command-api.js';
import {
  builtinCommands,
  builtinInvocation,
  pickerCommands,
  type BuiltinCommand,
} from './builtin-commands.js';
import type { PickerCommand, SlashCommand } from './command-types.js';
import { expandSlashCommand, insertCommand, matchCommands, slashQuery } from './slash-commands.js';

export interface CommandPickerOptions {
  /** The composer's draft. */
  readonly draft: string;
  readonly onSelect?: () => void;
  /** Runs a built-in command; Studio handles it and nothing is sent to the model. */
  readonly onBuiltin?: (command: BuiltinCommand, args: string) => void;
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
  /** The text to send for a draft: a known `/command arguments` is expanded. */
  expand(draft: string): string;
  /**
   * Runs the draft when it invokes a built-in (`/compact`, `/status`) and clears
   * the draft; returns whether it did, so the caller sends nothing.
   */
  runBuiltin(draft: string): boolean;
}

/**
 * Drives the slash-command picker. The command list is requested whenever the
 * draft starts with `/` after not doing so, so it is current each time the user
 * opens the picker, and a failed request keeps the last list.
 */
export function useCommandPicker(options: CommandPickerOptions): CommandPicker {
  const { draft, setDraft, inputRef } = options;
  const [commands, setCommands] = useState<readonly SlashCommand[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const [dismissedDraft, setDismissedDraft] = useState<string | null>(null);
  const [caretRequest, setCaretRequest] = useState<{ readonly caret: number } | null>(null);

  const query = slashQuery(draft);
  const startsWithSlash = draft.startsWith('/');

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

  const items = useMemo(
    () => (query === undefined ? [] : matchCommands(pickerCommands(commands), query)),
    [commands, query],
  );
  const open = items.length > 0 && dismissedDraft !== draft;
  const active = Math.min(activeIndex, Math.max(items.length - 1, 0));

  function select(command: PickerCommand): void {
    if (command.conflict === true) return;
    if (command.builtin === true) {
      const builtin = builtinCommands.find((candidate) => candidate.name === command.name);
      setDismissedDraft('');
      options.onSelect?.();
      setDraft('');
      if (builtin !== undefined) options.onBuiltin?.(builtin, '');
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
    expand: (text) => expandSlashCommand(text, commands),
    runBuiltin(text) {
      const invocation = builtinInvocation(text);
      if (invocation === undefined) return false;
      setDismissedDraft('');
      options.onSelect?.();
      setDraft('');
      options.onBuiltin?.(invocation.command, invocation.args);
      return true;
    },
  };
}
