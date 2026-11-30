import type { ReactElement } from 'react';

import type { PickerCommand } from './command-types.js';

/** The id of the list, for the composer's `aria-controls`. */
export const commandPickerListId = 'command-picker-list';

/** The id of one option, for the composer's `aria-activedescendant`. */
export function commandOptionId(key: string): string {
  return `command-option-${key}`;
}

/** The qualified name is unique even when several plugins share a bare name. */
export function commandOptionKey(command: PickerCommand): string {
  return command.qualifiedName;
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
          className={`command-option${index === activeIndex ? ' command-option-active' : ''}`}
          onMouseDown={(event) => {
            event.preventDefault();
            onSelect(command);
          }}
          onMouseEnter={() => onHover(index)}
        >
          <span className="command-name">
            /{command.label}
            {command.source === 'builtin' ? <span className="command-badge">内置</span> : null}
            {command.source === 'mcp' ? <span className="command-badge">MCP</span> : null}
          </span>
          <span className="command-title">{command.title}</span>
          {command.shadowed === true ? (
            <span className="command-description">
              与内置命令 /{command.name} 重名，只能用 /{command.qualifiedName} 调用
            </span>
          ) : command.label !== command.name ? (
            <span className="command-description">
              有多个同名命令，这是 {command.pluginId ?? command.mcp?.serverId} 提供的
            </span>
          ) : command.description === undefined ? null : (
            <span className="command-description">{command.description}</span>
          )}
        </li>
      ))}
    </ul>
  );
}
