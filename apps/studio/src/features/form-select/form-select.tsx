import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';

export type FormSelectOption = {
  readonly value: string;
  readonly label: string;
  readonly disabled?: boolean | undefined;
};

type FormSelectProps = {
  /** Accessible name of the combobox and its list. */
  readonly label: string;
  readonly value: string;
  /** Shown when `value` matches no option. */
  readonly placeholder?: string | undefined;
  readonly options: readonly FormSelectOption[];
  readonly onChange: (value: string) => void;
  readonly disabled?: boolean | undefined;
  /** Id of the trigger, for an external `<label htmlFor>`. */
  readonly id?: string | undefined;
  /** Blocks native form submission while `value` is empty. */
  readonly required?: boolean | undefined;
  /** `compact` matches 34px fields in dense forms and toolbars. */
  readonly size?: 'default' | 'compact' | undefined;
  /** Extra class on the root, used by pages to set the width. */
  readonly className?: string | undefined;
  /** Leading icon inside the trigger. */
  readonly icon?: ReactNode;
};

type FormSelectMenuPosition = {
  readonly top: number;
  readonly left: number;
  readonly width: number;
  readonly maxHeight: number;
};

const typeaheadResetMs = 600;

/** Index of the next enabled option from `start` in `step` direction, or `start` when none. */
function nextEnabled(options: readonly FormSelectOption[], start: number, step: 1 | -1): number {
  for (let index = start + step; index >= 0 && index < options.length; index += step) {
    if (options[index]?.disabled !== true) return index;
  }
  return start;
}

function firstEnabled(options: readonly FormSelectOption[]): number {
  return options.findIndex((option) => option.disabled !== true);
}

function lastEnabled(options: readonly FormSelectOption[]): number {
  for (let index = options.length - 1; index >= 0; index--) {
    if (options[index]?.disabled !== true) return index;
  }
  return -1;
}

/**
 * The one select control in Studio: a select-only combobox (WAI-ARIA APG)
 * that keeps focus on the trigger and points at the active option with
 * `aria-activedescendant`, so it reads and types like a native select while
 * the closed field and the open list follow the Studio visual language.
 */
export function FormSelect({
  label,
  value,
  placeholder = '',
  options,
  onChange,
  disabled = false,
  id,
  required = false,
  size = 'default',
  className,
  icon,
}: FormSelectProps): ReactElement {
  const listId = useId();
  const [isOpen, setIsOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [menuPosition, setMenuPosition] = useState<FormSelectMenuPosition | null>(null);
  const [menuHost, setMenuHost] = useState<HTMLElement | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const typeahead = useRef({ text: '', at: 0 });
  const selectedIndex = options.findIndex((option) => option.value === value);
  const selectedOption = options[selectedIndex];
  const optionId = (index: number) => `${listId}-option-${index}`;

  function open(index: number): void {
    if (disabled) return;
    // A modal makes everything outside its own root inert, so the list must render inside that root.
    setMenuHost(containerRef.current?.closest<HTMLElement>('[data-popover-root]') ?? document.body);
    setActiveIndex(index >= 0 ? index : firstEnabled(options));
    setIsOpen(true);
  }

  function close(): void {
    setIsOpen(false);
    setActiveIndex(-1);
  }

  function choose(index: number): void {
    const option = options[index];
    if (option === undefined || option.disabled === true) return;
    close();
    if (option.value !== value) onChange(option.value);
  }

  useEffect(() => {
    if (!disabled) return;
    setIsOpen(false);
    setActiveIndex(-1);
  }, [disabled]);

  useEffect(() => {
    if (!isOpen || activeIndex < 0) return;
    document
      .getElementById(`${listId}-option-${activeIndex}`)
      ?.scrollIntoView?.({ block: 'nearest' });
  }, [isOpen, activeIndex, listId]);

  useEffect(() => {
    if (!isOpen) {
      setMenuPosition(null);
      return;
    }

    function updateMenuPosition(): void {
      const trigger = triggerRef.current;
      if (trigger === null) {
        return;
      }

      const triggerRect = trigger.getBoundingClientRect();
      const viewportPadding = 12;
      const optionHeight = 42;
      const desiredHeight = Math.min(240, options.length * optionHeight + 10);
      const spaceBelow = window.innerHeight - triggerRect.bottom - viewportPadding;
      const spaceAbove = triggerRect.top - viewportPadding;
      const shouldOpenAbove = spaceBelow < desiredHeight && spaceAbove > spaceBelow;
      const maxHeight = Math.max(
        120,
        Math.min(desiredHeight, shouldOpenAbove ? spaceAbove : spaceBelow),
      );
      const left = Math.min(
        triggerRect.left,
        Math.max(viewportPadding, window.innerWidth - triggerRect.width - viewportPadding),
      );

      setMenuPosition({
        top: shouldOpenAbove
          ? Math.max(viewportPadding, triggerRect.top - maxHeight - 6)
          : triggerRect.bottom + 6,
        left,
        width: triggerRect.width,
        maxHeight,
      });
    }

    function handlePointerDown(event: PointerEvent): void {
      const target = event.target as Node;
      if (
        containerRef.current?.contains(target) !== true &&
        menuRef.current?.contains(target) !== true
      ) {
        close();
      }
    }

    updateMenuPosition();
    window.addEventListener('resize', updateMenuPosition);
    window.addEventListener('scroll', updateMenuPosition, true);
    document.addEventListener('pointerdown', handlePointerDown);
    return () => {
      window.removeEventListener('resize', updateMenuPosition);
      window.removeEventListener('scroll', updateMenuPosition, true);
      document.removeEventListener('pointerdown', handlePointerDown);
    };
  }, [isOpen, options.length]);

  /** Moves to the next option whose label starts with the typed text. */
  function matchTypeahead(key: string): number {
    const now = Date.now();
    const state = typeahead.current;
    state.text = now - state.at > typeaheadResetMs ? key : state.text + key;
    state.at = now;
    const query = state.text.toLocaleLowerCase();
    const from = isOpen ? activeIndex : selectedIndex;
    for (let offset = state.text.length === 1 ? 1 : 0; offset <= options.length; offset++) {
      const index = (Math.max(from, 0) + offset) % Math.max(options.length, 1);
      const option = options[index];
      if (option?.disabled !== true && option?.label.toLocaleLowerCase().startsWith(query)) {
        return index;
      }
    }
    return -1;
  }

  function handleKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>): void {
    const { key } = event;
    if (!isOpen) {
      if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Enter' || key === ' ') {
        event.preventDefault();
        open(selectedIndex);
      } else if (key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey) {
        const match = matchTypeahead(key);
        if (match >= 0) {
          event.preventDefault();
          open(match);
        }
      }
      return;
    }
    switch (key) {
      case 'ArrowDown':
        event.preventDefault();
        setActiveIndex((index) => nextEnabled(options, index, 1));
        return;
      case 'ArrowUp':
        event.preventDefault();
        setActiveIndex((index) => nextEnabled(options, index, -1));
        return;
      case 'Home':
      case 'PageUp':
        event.preventDefault();
        setActiveIndex(firstEnabled(options));
        return;
      case 'End':
      case 'PageDown':
        event.preventDefault();
        setActiveIndex(lastEnabled(options));
        return;
      case 'Enter':
      case ' ':
        event.preventDefault();
        choose(activeIndex);
        return;
      case 'Escape':
        // Close only the list; a surrounding dialog must stay open.
        event.preventDefault();
        event.stopPropagation();
        close();
        return;
      case 'Tab':
        close();
        return;
      default:
        if (key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey) {
          const match = matchTypeahead(key);
          if (match >= 0) {
            event.preventDefault();
            setActiveIndex(match);
          }
        }
    }
  }

  const rootClass = [
    'form-select',
    size === 'compact' ? 'form-select-compact' : undefined,
    isOpen ? 'form-select-open' : undefined,
    className,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div className={rootClass} ref={containerRef}>
      <button
        className="form-select-trigger"
        type="button"
        id={id}
        ref={triggerRef}
        role="combobox"
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        aria-controls={isOpen ? listId : undefined}
        aria-activedescendant={isOpen && activeIndex >= 0 ? optionId(activeIndex) : undefined}
        aria-required={required || undefined}
        data-value={value}
        disabled={disabled}
        onClick={() => (isOpen ? close() : open(selectedIndex))}
        onKeyDown={handleKeyDown}
        onBlur={close}
      >
        {icon === undefined ? null : <span className="form-select-icon">{icon}</span>}
        <span
          className={`form-select-value${selectedOption === undefined ? ' form-select-placeholder' : ''}`}
        >
          {selectedOption?.label ?? placeholder}
        </span>
        <ChevronDown className="form-select-chevron" aria-hidden="true" />
      </button>
      {required ? (
        <input
          className="form-select-validation"
          tabIndex={-1}
          aria-hidden="true"
          required
          value={value}
          onChange={() => undefined}
          onFocus={() => triggerRef.current?.focus()}
        />
      ) : null}
      {isOpen && menuPosition !== null && menuHost !== null
        ? createPortal(
            <div
              className="form-select-menu"
              id={listId}
              ref={menuRef}
              role="listbox"
              aria-label={label}
              // Keep focus on the trigger so its key handling and blur stay authoritative.
              onMouseDown={(event) => event.preventDefault()}
              onPointerDown={(event) => event.stopPropagation()}
              style={{
                top: menuPosition.top,
                left: menuPosition.left,
                width: menuPosition.width,
                maxHeight: menuPosition.maxHeight,
              }}
            >
              {options.map((option, index) => {
                const selected = option.value === value;
                const classes = [
                  'form-select-option',
                  selected ? 'form-select-option-selected' : undefined,
                  index === activeIndex ? 'form-select-option-active' : undefined,
                ]
                  .filter(Boolean)
                  .join(' ');
                return (
                  <div
                    className={classes}
                    id={optionId(index)}
                    role="option"
                    aria-selected={selected}
                    aria-disabled={option.disabled === true || undefined}
                    data-value={option.value}
                    key={option.value}
                    onPointerMove={() => {
                      if (option.disabled !== true && index !== activeIndex) setActiveIndex(index);
                    }}
                    onClick={() => choose(index)}
                  >
                    <span>{option.label}</span>
                    {selected ? <Check aria-hidden="true" /> : null}
                  </div>
                );
              })}
            </div>,
            menuHost,
          )
        : null}
    </div>
  );
}
