import { z } from 'zod';

/** Size of the first window, before the user resizes it. */
export const defaultWindowSize = { width: 1280, height: 820 } as const;

/** Smallest window the Studio layout is designed for. */
export const minimumWindowSize = { width: 960, height: 640 } as const;

/** How long window moves and resizes settle before the state file is written. */
export const windowStateDebounceMs = 500;

/** Part of the window that must stay inside a display so the user can still grab it. */
const minimumVisibleWidth = 100;
const minimumVisibleHeight = 48;

/** Window geometry stored in `desktop-state.json`; position is absent until the first save. */
export const windowStateSchema = z.object({
  x: z.number().int().optional(),
  y: z.number().int().optional(),
  width: z.number().int().min(1).max(100_000),
  height: z.number().int().min(1).max(100_000),
  maximized: z.boolean().optional(),
});

export type WindowState = z.infer<typeof windowStateSchema>;

export interface Rectangle {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** Constructor options derived from the saved state and the connected displays. */
export interface WindowPlacement {
  readonly width: number;
  readonly height: number;
  readonly minWidth: number;
  readonly minHeight: number;
  readonly x?: number;
  readonly y?: number;
  /** True when no usable position exists, so the window opens centered. */
  readonly center: boolean;
  readonly maximized: boolean;
}

function isVisibleOn(bounds: Rectangle, workArea: Rectangle): boolean {
  const overlapWidth =
    Math.min(bounds.x + bounds.width, workArea.x + workArea.width) - Math.max(bounds.x, workArea.x);
  const overlapHeight =
    Math.min(bounds.y + bounds.height, workArea.y + workArea.height) -
    Math.max(bounds.y, workArea.y);
  return overlapWidth >= minimumVisibleWidth && overlapHeight >= minimumVisibleHeight;
}

/**
 * Decides where the window opens. Sizes below the minimum are raised to it. A saved
 * position that no longer lies on any display (for example a disconnected monitor)
 * is dropped, and the window is centered on the primary display instead.
 */
export function resolveWindowPlacement(
  saved: WindowState | undefined,
  workAreas: readonly Rectangle[],
  primaryWorkArea: Rectangle,
): WindowPlacement {
  const requested = saved ?? defaultWindowSize;
  // A fresh window never exceeds the primary display; a saved size is kept as is.
  const limitWidth = saved === undefined ? primaryWorkArea.width : Number.POSITIVE_INFINITY;
  const limitHeight = saved === undefined ? primaryWorkArea.height : Number.POSITIVE_INFINITY;
  const width = Math.max(minimumWindowSize.width, Math.min(requested.width, limitWidth));
  const height = Math.max(minimumWindowSize.height, Math.min(requested.height, limitHeight));
  const base = {
    width,
    height,
    minWidth: minimumWindowSize.width,
    minHeight: minimumWindowSize.height,
    maximized: saved?.maximized === true,
  };
  if (saved?.x !== undefined && saved.y !== undefined) {
    const bounds = { x: saved.x, y: saved.y, width, height };
    if (workAreas.some((workArea) => isVisibleOn(bounds, workArea))) {
      return { ...base, x: saved.x, y: saved.y, center: false };
    }
  }
  return { ...base, center: true };
}

/** The slice of `BrowserWindow` the tracker needs; keeps the tracker testable without Electron. */
export interface TrackedWindow {
  isDestroyed(): boolean;
  isMaximized(): boolean;
  isMinimized(): boolean;
  isFullScreen(): boolean;
  getNormalBounds(): Rectangle;
  on(event: 'move' | 'resize' | 'maximize' | 'unmaximize' | 'close', listener: () => void): unknown;
}

export interface WindowStateTracker {
  /** Writes the latest geometry now and resolves once the write has finished. */
  flush(): Promise<void>;
  /** Resolves when every write started so far has finished. */
  idle(): Promise<void>;
}

/**
 * Records window geometry through `save`: changes are debounced, and closing the
 * window writes immediately. Bounds are the un-maximized ones, so restoring a
 * maximized window still has a sensible size to fall back to.
 */
export function trackWindowState(
  window: TrackedWindow,
  save: (state: WindowState) => Promise<unknown>,
  debounceMs: number = windowStateDebounceMs,
): WindowStateTracker {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last: WindowState | undefined;
  let pending: Promise<void> = Promise.resolve();

  const capture = (): void => {
    if (window.isDestroyed() || window.isMinimized()) {
      return;
    }
    const { x, y, width, height } = window.getNormalBounds();
    const parsed = windowStateSchema.safeParse({
      x: Math.round(x),
      y: Math.round(y),
      width: Math.round(width),
      height: Math.round(height),
      maximized: window.isMaximized() || window.isFullScreen(),
    });
    if (parsed.success) {
      last = parsed.data;
    }
  };

  const write = (): Promise<void> => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    capture();
    const state = last;
    if (state !== undefined) {
      pending = pending
        .then(() => save(state))
        .then(
          () => undefined,
          (error: unknown) => {
            console.error(
              'Weave Desktop could not record the window state:',
              error instanceof Error ? error.message : String(error),
            );
          },
        );
    }
    return pending;
  };

  const schedule = (): void => {
    capture();
    if (timer !== undefined) {
      clearTimeout(timer);
    }
    timer = setTimeout(() => {
      timer = undefined;
      void write();
    }, debounceMs);
  };

  window.on('move', schedule);
  window.on('resize', schedule);
  window.on('maximize', schedule);
  window.on('unmaximize', schedule);
  window.on('close', () => {
    void write();
  });

  return { flush: write, idle: () => pending };
}
