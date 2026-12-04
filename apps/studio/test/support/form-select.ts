import { fireEvent } from '@testing-library/react';

/** Opens a FormSelect combobox and clicks the option whose value is `value`. */
export function selectOption(trigger: HTMLElement, value: string): void {
  if (trigger.getAttribute('aria-expanded') !== 'true') fireEvent.click(trigger);
  const listId = trigger.getAttribute('aria-controls');
  const list = listId === null ? null : document.getElementById(listId);
  const option = [...(list?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])].find(
    (entry) => entry.dataset.value === value,
  );
  if (option === undefined) throw new Error(`FormSelect option with value "${value}" not found`);
  fireEvent.click(option);
}

/** The value a FormSelect combobox currently shows. */
export function selectedValue(trigger: HTMLElement): string | undefined {
  return trigger.dataset.value;
}
