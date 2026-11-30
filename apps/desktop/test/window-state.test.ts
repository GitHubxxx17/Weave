import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  defaultWindowSize,
  minimumWindowSize,
  resolveWindowPlacement,
  trackWindowState,
  windowStateDebounceMs,
  windowStateSchema,
  type Rectangle,
  type TrackedWindow,
} from '../src/window-state.js';

const display: Rectangle = { x: 0, y: 0, width: 1920, height: 1080 };
const second: Rectangle = { x: 1920, y: 0, width: 1280, height: 1024 };

describe('resolveWindowPlacement', () => {
  it('centers a default 1280x820 window on first launch', () => {
    expect(resolveWindowPlacement(undefined, [display], display)).toEqual({
      ...defaultWindowSize,
      minWidth: 960,
      minHeight: 640,
      center: true,
      maximized: false,
    });
  });

  it('keeps the first window inside a small primary display but never below the minimum', () => {
    const small = { x: 0, y: 0, width: 1024, height: 700 };
    expect(resolveWindowPlacement(undefined, [small], small)).toMatchObject({
      width: 1024,
      height: 700,
    });
    const tiny = { x: 0, y: 0, width: 800, height: 600 };
    expect(resolveWindowPlacement(undefined, [tiny], tiny)).toMatchObject({
      width: minimumWindowSize.width,
      height: minimumWindowSize.height,
    });
  });

  it('restores a saved position on a visible display', () => {
    const placement = resolveWindowPlacement(
      { x: 2000, y: 100, width: 1100, height: 700, maximized: true },
      [display, second],
      display,
    );
    expect(placement).toMatchObject({
      x: 2000,
      y: 100,
      width: 1100,
      height: 700,
      center: false,
      maximized: true,
    });
  });

  it('centers on the primary display when the saved position is off every display', () => {
    const placement = resolveWindowPlacement(
      { x: 2000, y: 100, width: 1100, height: 700 },
      [display],
      display,
    );
    expect(placement.center).toBe(true);
    expect(placement).not.toHaveProperty('x');
    expect(placement).toMatchObject({ width: 1100, height: 700, maximized: false });
  });

  it('treats a window with only a sliver on a display as off-screen', () => {
    const placement = resolveWindowPlacement(
      { x: 1900, y: 100, width: 1100, height: 700 },
      [display],
      display,
    );
    expect(placement.center).toBe(true);
  });

  it('raises a saved size below the minimum', () => {
    expect(
      resolveWindowPlacement({ x: 10, y: 10, width: 400, height: 300 }, [display], display),
    ).toMatchObject({ x: 10, y: 10, width: 960, height: 640 });
  });
});

describe('windowStateSchema', () => {
  it('accepts a size without position and rejects invalid geometry', () => {
    expect(windowStateSchema.safeParse({ width: 1000, height: 700 }).success).toBe(true);
    expect(windowStateSchema.safeParse({ width: 0, height: 700 }).success).toBe(false);
    expect(windowStateSchema.safeParse({ width: 1000.5, height: 700 }).success).toBe(false);
    expect(windowStateSchema.safeParse({ width: 1000, height: 700, x: '1' }).success).toBe(false);
  });
});

describe('trackWindowState', () => {
  type Listener = () => void;

  function createWindow() {
    const listeners = new Map<string, Listener>();
    const state = {
      destroyed: false,
      maximized: false,
      minimized: false,
      bounds: { x: 10, y: 20, width: 1200, height: 800 },
    };
    const window: TrackedWindow = {
      isDestroyed: () => state.destroyed,
      isMaximized: () => state.maximized,
      isMinimized: () => state.minimized,
      isFullScreen: () => false,
      getNormalBounds: () => state.bounds,
      on: (event, listener) => {
        listeners.set(event, listener);
      },
    };
    return { window, state, emit: (event: string) => listeners.get(event)?.() };
  }

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('writes once after a burst of moves and resizes', async () => {
    const { window, state, emit } = createWindow();
    const save = vi.fn(async () => undefined);
    trackWindowState(window, save);

    emit('move');
    state.bounds = { x: 30, y: 40, width: 1250, height: 810 };
    emit('resize');
    await vi.advanceTimersByTimeAsync(windowStateDebounceMs - 1);
    expect(save).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith({
      x: 30,
      y: 40,
      width: 1250,
      height: 810,
      maximized: false,
    });
  });

  it('records the maximized flag with the un-maximized bounds', async () => {
    const { window, state, emit } = createWindow();
    const save = vi.fn(async () => undefined);
    trackWindowState(window, save);

    state.maximized = true;
    emit('maximize');
    await vi.advanceTimersByTimeAsync(windowStateDebounceMs);

    expect(save).toHaveBeenCalledWith({ x: 10, y: 20, width: 1200, height: 800, maximized: true });
  });

  it('writes immediately on close and again on flush without a destroyed window', async () => {
    const { window, state, emit } = createWindow();
    const save = vi.fn(async () => undefined);
    const tracker = trackWindowState(window, save);

    emit('move');
    emit('close');
    await tracker.idle();
    expect(save).toHaveBeenCalledTimes(1);

    state.destroyed = true;
    state.bounds = { x: 0, y: 0, width: 1, height: 1 };
    await tracker.flush();
    expect(save).toHaveBeenLastCalledWith({
      x: 10,
      y: 20,
      width: 1200,
      height: 800,
      maximized: false,
    });
  });

  it('ignores a minimized window and survives write failures', async () => {
    const { window, state, emit } = createWindow();
    const save = vi.fn(async () => {
      throw new Error('disk full');
    });
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const tracker = trackWindowState(window, save);

    state.minimized = true;
    await tracker.flush();
    expect(save).not.toHaveBeenCalled();

    state.minimized = false;
    emit('move');
    await expect(tracker.flush()).resolves.toBeUndefined();
    expect(save).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });
});
