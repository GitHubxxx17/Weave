import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';

/** Below this width the right panel is an overlay instead of a grid column. */
export const narrowPanelBreakpoint = 1180;

const narrowQuery = `(max-width: ${narrowPanelBreakpoint - 0.02}px)`;

function subscribeNarrow(onChange: () => void): () => void {
  const media = globalThis.window?.matchMedia?.(narrowQuery);
  media?.addEventListener('change', onChange);
  return () => media?.removeEventListener('change', onChange);
}

function readNarrow(): boolean {
  return globalThis.window?.matchMedia?.(narrowQuery).matches === true;
}

/** True while the window is narrower than 1180px. Without `matchMedia` the window counts as wide. */
export function useIsNarrowWindow(): boolean {
  return useSyncExternalStore(subscribeNarrow, readNarrow, () => false);
}

export interface ResponsivePanel {
  readonly isOpen: boolean;
  readonly setOpen: (open: boolean) => void;
  /** True when the panel shows as an overlay with a scrim. */
  readonly isOverlay: boolean;
}

/**
 * Open state of the right panel. At 1180px and wider it follows the user's
 * preference. Below that the panel starts closed and opens as an overlay; the
 * overlay state never overwrites the wide preference, and it closes again when
 * the window grows back, so the wide preference is restored as it was.
 */
export function useResponsivePanel(initialWideOpen = true): ResponsivePanel {
  const narrow = useIsNarrowWindow();
  const [wideOpen, setWideOpen] = useState(initialWideOpen);
  const [overlayOpen, setOverlayOpen] = useState(false);

  useEffect(() => {
    // Every crossing of the breakpoint starts the overlay closed.
    setOverlayOpen(false);
  }, [narrow]);

  const setOpen = useCallback(
    (open: boolean) => {
      if (narrow) {
        setOverlayOpen(open);
      } else {
        setWideOpen(open);
      }
    },
    [narrow],
  );

  return {
    isOpen: narrow ? overlayOpen : wideOpen,
    setOpen,
    isOverlay: narrow,
  };
}
