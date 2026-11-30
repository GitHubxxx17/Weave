import { useRef, useState, type RefObject } from 'react';

import { getMcpPrompt, mcpPromptDraft } from './mcp-prompt-api.js';
import type { SlashCommand } from './command-types.js';

/** The parameter form of an MCP prompt command that is open above the composer. */
export interface McpPromptForm {
  readonly command: SlashCommand;
  readonly values: Readonly<Record<string, string>>;
  readonly busy: boolean;
  readonly error: string | undefined;
}

export interface McpPromptController {
  readonly form: McpPromptForm | undefined;
  /** Opens the form, or runs the prompt at once when it declares no arguments. */
  start(command: SlashCommand): void;
  setValue(name: string, value: string): void;
  submit(): void;
  cancel(): void;
}

export interface McpPromptOptions {
  readonly setDraft: (draft: string) => void;
  readonly inputRef: RefObject<HTMLTextAreaElement | null>;
  readonly onNotice?: ((message: string) => void) | undefined;
}

/**
 * Runs `prompts/get` and puts the returned text into the composer draft. Nothing is sent: the
 * user reads the draft, which names its source, and decides.
 */
export function useMcpPrompt(options: McpPromptOptions): McpPromptController {
  const [form, setForm] = useState<McpPromptForm | undefined>();
  const request = useRef<AbortController | null>(null);

  function run(command: SlashCommand, values: Readonly<Record<string, string>>): void {
    const target = command.mcp;
    if (target === undefined) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const filled = Object.fromEntries(
      Object.entries(values).filter(([, value]) => value.trim() !== ''),
    );
    setForm((current) =>
      current === undefined ? current : { ...current, busy: true, error: undefined },
    );
    void getMcpPrompt(target.serverId, target.promptName, filled, controller.signal).then(
      (result) => {
        if (controller.signal.aborted) return;
        request.current = null;
        setForm(undefined);
        options.setDraft(mcpPromptDraft(result));
        options.inputRef.current?.focus();
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        request.current = null;
        const message = error instanceof Error ? error.message : '读取 MCP 提示词失败';
        // A prompt without a form has nowhere to show the failure.
        setForm((current) =>
          current === undefined ? current : { ...current, busy: false, error: message },
        );
        if (Object.keys(target.arguments).length === 0) options.onNotice?.(message);
      },
    );
  }

  return {
    form,
    start(command) {
      const target = command.mcp;
      if (target === undefined) return;
      if (target.arguments.length === 0) {
        run(command, {});
        return;
      }
      setForm({ command, values: {}, busy: false, error: undefined });
    },
    setValue(name, value) {
      setForm((current) =>
        current === undefined
          ? current
          : { ...current, values: { ...current.values, [name]: value } },
      );
    },
    submit() {
      if (form === undefined || form.busy) return;
      const missing = form.command.mcp?.arguments.find(
        (argument) =>
          argument.required === true && (form.values[argument.name] ?? '').trim() === '',
      );
      if (missing !== undefined) {
        setForm({ ...form, error: `请填写必填项：${missing.name}` });
        return;
      }
      run(form.command, form.values);
    },
    cancel() {
      request.current?.abort();
      request.current = null;
      setForm(undefined);
    },
  };
}
