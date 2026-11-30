import type { KeyboardEvent, ReactElement } from 'react';

import type { McpPromptController } from './use-mcp-prompt.js';

import './mcp-prompt-form.css';

/**
 * The arguments an MCP prompt declares, shown above the composer. Required ones are marked.
 * Confirming runs `prompts/get` and puts the text into the draft; it is never sent from here.
 */
export function McpPromptFormView({
  controller,
}: {
  readonly controller: McpPromptController;
}): ReactElement | null {
  const form = controller.form;
  const target = form?.command.mcp;
  if (form === undefined || target === undefined) return null;
  // Not a <form>: the composer is one, and a submit would bubble up and send a message.
  const submitOnEnter = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    controller.submit();
  };
  return (
    <div className="mcp-prompt-form" role="group" aria-label="MCP 提示词参数">
      <h3>/{form.command.qualifiedName}</h3>
      <p className="mcp-prompt-form-note">
        {form.command.description === undefined ? '' : `${form.command.description}。`}
        提示词来自第三方 MCP 服务；确认后内容会放进输入框，由你检查后再发送。
      </p>
      {target.arguments.map((argument, index) => (
        <label key={argument.name}>
          <span>
            {argument.name}
            {argument.required === true ? (
              <span className="mcp-prompt-form-required" aria-label="必填">
                *
              </span>
            ) : null}
          </span>
          <input
            value={form.values[argument.name] ?? ''}
            disabled={form.busy}
            required={argument.required === true}
            autoFocus={index === 0}
            onChange={(event) => controller.setValue(argument.name, event.target.value)}
            onKeyDown={submitOnEnter}
          />
          {argument.description === undefined ? null : <small>{argument.description}</small>}
        </label>
      ))}
      {form.error === undefined ? null : (
        <p className="mcp-prompt-form-error" role="alert">
          {form.error}
        </p>
      )}
      <div className="mcp-prompt-form-actions">
        <button type="button" onClick={controller.cancel}>
          取消
        </button>
        <button
          type="button"
          className="mcp-prompt-form-submit"
          disabled={form.busy}
          onClick={controller.submit}
        >
          插入输入框
        </button>
      </div>
    </div>
  );
}
