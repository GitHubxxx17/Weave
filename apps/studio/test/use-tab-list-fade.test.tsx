// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { useTabListFade } from '../src/features/panel/use-tab-list-fade.js';

afterEach(cleanup);

function Probe({ hidden = false }: { hidden?: boolean }) {
  const frame = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useTabListFade(frame, list, 3, hidden);
  return (
    <div ref={frame} data-testid="frame">
      <div ref={list} data-testid="list" />
    </div>
  );
}

function size(list: HTMLElement, scrollWidth: number, clientWidth: number): void {
  Object.defineProperty(list, 'scrollWidth', { configurable: true, value: scrollWidth });
  Object.defineProperty(list, 'clientWidth', { configurable: true, value: clientWidth });
}

describe('useTabListFade', () => {
  it('shows no fade when every tab fits', () => {
    const view = render(<Probe />);
    const list = view.getByTestId('list');
    size(list, 200, 200);
    fireEvent.scroll(list);
    expect(view.getByTestId('frame').hasAttribute('data-fade-start')).toBe(false);
    expect(view.getByTestId('frame').hasAttribute('data-fade-end')).toBe(false);
  });

  it('fades the clipped side only and follows the scroll position', () => {
    const view = render(<Probe />);
    const list = view.getByTestId('list');
    const frame = view.getByTestId('frame');
    size(list, 400, 200);
    list.scrollLeft = 0;
    fireEvent.scroll(list);
    expect(frame.hasAttribute('data-fade-start')).toBe(false);
    expect(frame.hasAttribute('data-fade-end')).toBe(true);
    list.scrollLeft = 100;
    fireEvent.scroll(list);
    expect(frame.hasAttribute('data-fade-start')).toBe(true);
    expect(frame.hasAttribute('data-fade-end')).toBe(true);
    list.scrollLeft = 200;
    fireEvent.scroll(list);
    expect(frame.hasAttribute('data-fade-start')).toBe(true);
    expect(frame.hasAttribute('data-fade-end')).toBe(false);
  });
});
