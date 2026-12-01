// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useFindShortcut } from '../src/features/conversation/use-find-shortcut.js';

afterEach(cleanup);
const mac = /mac|iphone|ipad/i.test(navigator.platform);
const chord = mac ? { metaKey: true } : { ctrlKey: true };

function Probe({ enabled, onFind }: { enabled: boolean; onFind: () => void }) {
  useFindShortcut(enabled, onFind);
  return <textarea aria-label="composer" />;
}

describe('useFindShortcut', () => {
  it('opens find, also from inside an input, and blocks the browser find', () => {
    const onFind = vi.fn();
    const view = render(<Probe enabled onFind={onFind} />);
    const input = view.getByRole('textbox');
    input.focus();
    const notPrevented = fireEvent.keyDown(input, { key: 'f', ...chord });
    expect(notPrevented).toBe(false);
    expect(onFind).toHaveBeenCalledTimes(1);
  });
  it('ignores other keys and is inert when disabled', () => {
    const onFind = vi.fn();
    const view = render(<Probe enabled onFind={onFind} />);
    fireEvent.keyDown(document.body, { key: 'f' });
    fireEvent.keyDown(document.body, { key: 'g', ...chord });
    view.rerender(<Probe enabled={false} onFind={onFind} />);
    fireEvent.keyDown(document.body, { key: 'f', ...chord });
    expect(onFind).not.toHaveBeenCalled();
  });
});
