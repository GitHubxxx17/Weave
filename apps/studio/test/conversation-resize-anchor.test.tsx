// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { useConversationViewport } from '../src/features/conversation/use-conversation-viewport.js';

afterEach(cleanup);

/** A scroll container with one tall row whose layout is computed from `rowTop` and `rowHeight`. */
const layout = { rowTop: 0, rowHeight: 1000 };

type View = ReturnType<typeof useConversationViewport>;
let view: View;

function Harness() {
  view = useConversationViewport('s', 1);
  return (
    <div
      data-testid="scroll"
      ref={(element) => {
        view.scrollRef.current = element;
        if (element === null || element.dataset.ready === 'true') return;
        element.dataset.ready = 'true';
        Object.defineProperty(element, 'scrollHeight', { configurable: true, value: 5000 });
        Object.defineProperty(element, 'clientHeight', { configurable: true, value: 600 });
        element.getBoundingClientRect = () => ({ top: 0, bottom: 600, height: 600 }) as DOMRect;
      }}
      onScroll={view.onScroll}
      onWheel={view.onUserScroll}
    >
      <article
        data-message-id="tall"
        ref={(row) => {
          if (row === null) return;
          row.getBoundingClientRect = () => {
            const top = layout.rowTop - (screen.getByTestId('scroll').scrollTop ?? 0);
            return {
              top,
              bottom: top + layout.rowHeight,
              height: layout.rowHeight,
            } as DOMRect;
          };
        }}
      />
    </div>
  );
}

function startReading(scrollTop: number): HTMLElement {
  layout.rowTop = 0;
  layout.rowHeight = 1000;
  render(<Harness />);
  const element = screen.getByTestId('scroll');
  act(() => {
    element.scrollTop = scrollTop;
    fireEvent.wheel(element, { deltaY: -1 });
    fireEvent.scroll(element);
  });
  return element;
}

describe('reading position across width changes', () => {
  it('keeps the same fraction of a tall row above the viewport when it re-wraps', () => {
    const element = startReading(300); // 30% of the row is above the viewport top
    layout.rowHeight = 2000;
    act(() => view.reconcile({ rescale: true }));
    expect(element.scrollTop).toBe(600);
    layout.rowHeight = 500;
    act(() => view.reconcile({ rescale: true }));
    expect(element.scrollTop).toBe(150);
  });

  it('returns to the original position after widening and narrowing again', () => {
    const element = startReading(300);
    for (const height of [1400, 1700, 1000]) {
      layout.rowHeight = height;
      act(() => view.reconcile({ rescale: true }));
    }
    expect(element.scrollTop).toBeCloseTo(300, 0);
  });

  it('keeps the pixel offset on ordinary content changes', () => {
    const element = startReading(300);
    layout.rowHeight = 2000;
    act(() => view.reconcile());
    expect(element.scrollTop).toBe(300);
  });
});
