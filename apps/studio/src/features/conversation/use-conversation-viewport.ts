import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

interface ViewportAnchor {
  readonly rowId: string;
  readonly offset: number;
  /** Row height when captured; lets a width change keep the reading position inside a tall row. */
  readonly height: number;
}
export const conversationFollowThreshold = 80;

/** Align an exact descendant, including parameters far inside one tall row. */
export function revealViewportTarget(scroll: HTMLElement, target: HTMLElement): void {
  const bounds = scroll.getBoundingClientRect();
  const rect = target.getBoundingClientRect();
  if (rect.top < bounds.top + 12 || rect.bottom > bounds.top + scroll.clientHeight - 12) {
    scroll.scrollTop += rect.top - bounds.top - 12;
  }
}

/** One adapter owns following, reveal commands and measured reading anchors. */
export function useConversationViewport(sessionId: string, contentVersion: unknown) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const following = useRef(true);
  const navigating = useRef(false);
  const lastTop = useRef(0);
  const anchor = useRef<ViewportAnchor | undefined>(undefined);
  const frame = useRef<number | undefined>(undefined);
  const userScrollUntil = useRef(0);
  const [anchorRowId, setAnchorRowId] = useState<string | undefined>(undefined);
  const [isAtBottom, setIsAtBottom] = useState(true);

  const captureAnchor = useCallback(() => {
    const element = scrollRef.current;
    if (element === null) return;
    if (navigating.current) return;
    const top = element.getBoundingClientRect().top;
    const rows = element.querySelectorAll<HTMLElement>('[data-message-id]');
    for (const row of rows) {
      const rect = row.getBoundingClientRect();
      if (rect.bottom > top && rect.top < top + element.clientHeight) {
        anchor.current = {
          rowId: row.dataset.messageId!,
          offset: rect.top - top,
          height: rect.height,
        };
        setAnchorRowId(row.dataset.messageId);
        return;
      }
    }
  }, []);

  const reconcile = useCallback((options?: { readonly rescale?: boolean }) => {
    const element = scrollRef.current;
    if (element === null) return;
    if (navigating.current) return;
    if (following.current) {
      element.scrollTop = element.scrollHeight;
      lastTop.current = element.scrollTop;
      return;
    }
    const saved = anchor.current;
    if (saved !== undefined) {
      const row = [...element.querySelectorAll<HTMLElement>('[data-message-id]')].find(
        (entry) => entry.dataset.messageId === saved.rowId,
      );
      if (row !== undefined) {
        const rect = row.getBoundingClientRect();
        // After a width change the row re-wraps. When its top is above the
        // viewport, keep the same fraction of the row above the viewport edge
        // instead of the same pixel offset, so the text being read stays put.
        const rescaled =
          options?.rescale === true &&
          saved.offset < 0 &&
          saved.height > 0 &&
          Math.abs(rect.height - saved.height) > 0.5;
        const wanted = rescaled ? (saved.offset * rect.height) / saved.height : saved.offset;
        const displacement = rect.top - element.getBoundingClientRect().top - wanted;
        if (Math.abs(displacement) > 0.25) element.scrollTop += displacement;
        if (rescaled) anchor.current = { rowId: saved.rowId, offset: wanted, height: rect.height };
      }
    }
    lastTop.current = element.scrollTop;
  }, []);
  const scheduleReconcile = useCallback(() => {
    if (frame.current !== undefined) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = undefined;
      reconcile();
    });
  }, [reconcile]);
  const onScroll = useCallback(() => {
    const element = scrollRef.current;
    if (element === null) return;
    if (navigating.current) {
      lastTop.current = element.scrollTop;
      return;
    }
    const nearBottom =
      element.scrollHeight - element.scrollTop - element.clientHeight <=
      conversationFollowThreshold;
    if (nearBottom) following.current = true;
    else if (element.scrollTop < lastTop.current - 1 && performance.now() < userScrollUntil.current)
      following.current = false;
    lastTop.current = element.scrollTop;
    setIsAtBottom(nearBottom);
    if (!following.current && performance.now() < userScrollUntil.current) captureAnchor();
  }, [captureAnchor]);
  const pauseFollowing = useCallback(() => {
    following.current = false;
    navigating.current = true;
    anchor.current = undefined;
    setAnchorRowId(undefined);
    setIsAtBottom(false);
  }, []);
  const scrollToBottom = useCallback(() => {
    navigating.current = false;
    following.current = true;
    anchor.current = undefined;
    setAnchorRowId(undefined);
    setIsAtBottom(true);
    reconcile();
    scheduleReconcile();
  }, [reconcile, scheduleReconcile]);
  const revealElement = useCallback((target: HTMLElement) => {
    const element = scrollRef.current;
    if (element === null) return;
    following.current = false;
    revealViewportTarget(element, target);
    lastTop.current = element.scrollTop;
  }, []);
  const finishNavigation = useCallback(() => {
    navigating.current = false;
    following.current = false;
    captureAnchor();
  }, [captureAnchor]);

  useLayoutEffect(() => {
    navigating.current = false;
    following.current = true;
    anchor.current = undefined;
    setAnchorRowId(undefined);
    setIsAtBottom(true);
    reconcile();
    scheduleReconcile();
  }, [sessionId, reconcile, scheduleReconcile]);
  useLayoutEffect(reconcile, [contentVersion, reconcile]);
  useEffect(
    () => () => {
      if (frame.current !== undefined) cancelAnimationFrame(frame.current);
    },
    [],
  );
  return {
    scrollRef,
    following,
    anchor,
    anchorRowId,
    isAtBottom,
    onScroll,
    captureAnchor,
    pauseFollowing,
    scrollToBottom,
    revealElement,
    finishNavigation,
    onUserScroll: () => {
      userScrollUntil.current = performance.now() + 300;
    },
    scheduleReconcile,
    reconcile,
  };
}
