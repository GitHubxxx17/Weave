// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState, type ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FormSelect, type FormSelectOption } from '../src/features/form-select/form-select.js';

const options: readonly FormSelectOption[] = [
  { value: 'stdio', label: '本地进程' },
  { value: 'http', label: '远程地址' },
  { value: 'sse', label: '旧版 SSE', disabled: true },
  { value: 'ws', label: 'WebSocket' },
];

function Harness({
  onChange,
  disabled,
}: {
  readonly onChange?: (value: string) => void;
  readonly disabled?: boolean;
}): ReactElement {
  const [value, setValue] = useState('stdio');
  return (
    <FormSelect
      label="连接方式"
      value={value}
      options={options}
      disabled={disabled}
      onChange={(next) => {
        setValue(next);
        onChange?.(next);
      }}
    />
  );
}

const trigger = () => screen.getByRole('combobox', { name: '连接方式' });
const activeLabel = () =>
  document.getElementById(trigger().getAttribute('aria-activedescendant') ?? '')?.textContent;

afterEach(cleanup);

describe('FormSelect', () => {
  it('exposes a select-only combobox whose list is portaled to the body', () => {
    render(<Harness />);
    expect(trigger().getAttribute('aria-haspopup')).toBe('listbox');
    expect(trigger().getAttribute('aria-expanded')).toBe('false');
    expect(trigger().textContent).toBe('本地进程');
    expect(screen.queryByRole('listbox')).toBeNull();

    fireEvent.click(trigger());
    const list = screen.getByRole('listbox', { name: '连接方式' });
    expect(list.parentElement).toBe(document.body);
    expect(trigger().getAttribute('aria-controls')).toBe(list.id);
    expect(screen.getByRole('option', { name: '本地进程' }).getAttribute('aria-selected')).toBe(
      'true',
    );
    expect(activeLabel()).toBe('本地进程');
  });

  it('picks an option with the mouse and ignores disabled options', () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    fireEvent.click(trigger());
    fireEvent.click(screen.getByRole('option', { name: '旧版 SSE' }));
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole('listbox')).toBeTruthy();

    fireEvent.click(screen.getByRole('option', { name: '远程地址' }));
    expect(onChange).toHaveBeenCalledWith('http');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(trigger().textContent).toBe('远程地址');
    expect(trigger().dataset.value).toBe('http');
  });

  it('moves with the arrow keys, skips disabled options and chooses with Enter', () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    fireEvent.keyDown(trigger(), { key: 'ArrowDown' });
    expect(activeLabel()).toBe('本地进程');
    fireEvent.keyDown(trigger(), { key: 'ArrowDown' });
    fireEvent.keyDown(trigger(), { key: 'ArrowDown' });
    expect(activeLabel()).toBe('WebSocket');
    fireEvent.keyDown(trigger(), { key: 'ArrowDown' });
    expect(activeLabel()).toBe('WebSocket');
    fireEvent.keyDown(trigger(), { key: 'Home' });
    expect(activeLabel()).toBe('本地进程');
    fireEvent.keyDown(trigger(), { key: 'End' });
    fireEvent.keyDown(trigger(), { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('ws');
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('jumps by typed text', () => {
    render(<Harness />);
    fireEvent.keyDown(trigger(), { key: 'w' });
    expect(activeLabel()).toBe('WebSocket');
  });

  it('closes on Escape without letting a surrounding dialog see the key', () => {
    const outer = vi.fn();
    render(
      <div onKeyDown={outer}>
        <Harness />
      </div>,
    );
    fireEvent.click(trigger());
    fireEvent.keyDown(trigger(), { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(outer).not.toHaveBeenCalled();
  });

  it('renders the list inside the nearest popover root so a modal can keep the rest inert', () => {
    render(
      <div data-popover-root="" data-testid="root">
        <Harness />
      </div>,
    );
    fireEvent.click(trigger());
    expect(screen.getByRole('listbox').parentElement).toBe(screen.getByTestId('root'));
  });

  it('closes when focus leaves the trigger', () => {
    render(<Harness />);
    fireEvent.click(trigger());
    fireEvent.blur(trigger());
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('does not open while disabled', () => {
    render(<Harness disabled />);
    expect((trigger() as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(trigger(), { key: 'ArrowDown' });
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('shows the placeholder and blocks form submission while a required value is empty', () => {
    const submit = vi.fn((event: { preventDefault: () => void }) => event.preventDefault());
    render(
      <form onSubmit={submit}>
        <FormSelect
          id="mode"
          label="Mode"
          required
          value=""
          placeholder="请选择"
          options={[{ value: 'full', label: 'Full' }]}
          onChange={() => undefined}
        />
        <button type="submit">提交</button>
      </form>,
    );
    const mode = screen.getByRole('combobox', { name: 'Mode' });
    expect(mode.id).toBe('mode');
    expect(mode.textContent).toBe('请选择');
    expect(mode.getAttribute('aria-required')).toBe('true');
    expect((document.querySelector('form') as HTMLFormElement).checkValidity()).toBe(false);
  });
});
