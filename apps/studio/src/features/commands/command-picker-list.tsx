import type { ReactElement } from 'react';

import type { PickerCommand } from './command-types.js';

/** The id of the list, for the composer's `aria-controls`. */
export const commandPickerListId = 'command-picker-list';

/** The id of one option, for the composer's `aria-activedescendant`. */
export function commandOptionId(key: string): string {
  return `command-option-${key}`;
}

/** Distinguishes a plugin command from the built-in it conflicts with. */
export function commandOptionKey(command: PickerCommand): string {
  return command.conflict === true ? `${command.name}-conflict` : command.name;
}

export interface CommandPickerListProps {
  readonly commands: readonly PickerCommand[];
  readonly activeIndex: number;
  readonly onSelect: (command: PickerCommand) => void;
  readonly onHover: (index: number) => void;
}

/**
 * The slash commands that fit the draft. Options take the mouse press instead of
 * the click so the composer keeps its focus and caret while one is chosen.
 */
export function CommandPickerList({
  commands,
  activeIndex,
  onSelect,
  onHover,
}: CommandPickerListProps): ReactElement {
  return (
    <ul className="command-picker" id={commandPickerListId} role="listbox" aria-label="斜杠命令">
      {commands.map((command, index) => (
        <li
          key={commandOptionKey(command)}
          id={commandOptionId(commandOptionKey(command))}
          role="option"
          aria-selected={index === activeIndex}
          aria-disabled={command.conflict === true ? true : undefined}
          className={`command-option${index === activeIndex ? ' command-option-active' : ''}${command.conflict === true ? ' command-option-conflict' : ''}`}
          onMouseDown={(event) => {
            event.preventDefault();
            if (command.conflict !== true) onSelect(command);
          }}
          onMouseEnter={() => onHover(index)}
        >
          <span className="command-name">
            /{command.name}
            {command.builtin === true ? <span className="command-badge">内置</span> : null}
          </span>
          <span className="command-title">{command.title}</span>
          {command.conflict === true ? (
            <span className="command-description">
              与内置命令 /{command.name} 重名，输入时执行内置命令，此插件命令不可用
            </span>
          ) : command.description === undefined ? null : (
            <span className="command-description">{command.description}</span>
          )}
        </li>
      ))}
    </ul>
  );
}
