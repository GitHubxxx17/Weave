import { useEffect, type RefObject } from 'react';

/** Distance in px from an edge below which that edge counts as reached. */
const edgeTolerance = 1;

/**
 * Marks the frame with `data-fade-start` / `data-fade-end` while the tab list
 * has more tabs hidden past that edge, so CSS can draw a fade as the scroll
 * hint. Writes attributes directly: scrolling must not re-render the panel.
 */
export function useTabListFade(
  frameRef: RefObject<HTMLElement | null>,
  listRef: RefObject<HTMLElement | null>,
  tabCount: number,
  hidden: boolean,
): void {
  useEffect(() => {
    const frame = frameRef.current;
    const list = listRef.current;
    if (frame === null || list === null || hidden) return undefined;
    const update = (): void => {
      const overflow = list.scrollWidth - list.clientWidth;
      frame.toggleAttribute(
        'data-fade-start',
        overflow > edgeTolerance && list.scrollLeft > edgeTolerance,
      );
      frame.toggleAttribute(
        'data-fade-end',
        overflow > edgeTolerance && list.scrollLeft < overflow - edgeTolerance,
      );
    };
    update();
    list.addEventListener('scroll', update, { passive: true });
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(update);
    observer?.observe(list);
    return () => {
      list.removeEventListener('scroll', update);
      observer?.disconnect();
    };
  }, [frameRef, listRef, tabCount, hidden]);
}
