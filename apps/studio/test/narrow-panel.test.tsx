// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';

import { PanelOverlayScrim } from '../src/app/panel-overlay-scrim.js';
import { useResponsivePanel } from '../src/app/use-responsive-panel.js';

/** A controllable stand-in for `window.matchMedia` that only knows the narrow query. */
function installMatchMedia(initialNarrow: boolean): (narrow: boolean) => void {
  let narrow = initialNarrow;
  const listeners = new Set<() => void>();
  vi.stubGlobal('matchMedia', () => ({
    get matches() {
      return narrow;
    },
    addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
  }));
  window.matchMedia = globalThis.matchMedia;
  return (next) => {
    narrow = next;
    act(() => {
      listeners.forEach((listener) => listener());
    });
  };
}

describe('右侧面板在窄窗口下的状态', () => {
  beforeEach(() => {
    vi.stubGlobal('matchMedia', undefined);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('宽屏沿用展开偏好，不显示为覆盖层', () => {
    installMatchMedia(false);
    const { result } = renderHook(() => useResponsivePanel());
    expect(result.current).toMatchObject({ isOpen: true, isOverlay: false });
  });

  it('窄屏默认收起，手动打开后是覆盖层', () => {
    installMatchMedia(true);
    const { result } = renderHook(() => useResponsivePanel());
    expect(result.current).toMatchObject({ isOpen: false, isOverlay: true });

    act(() => result.current.setOpen(true));
    expect(result.current.isOpen).toBe(true);
    act(() => result.current.setOpen(false));
    expect(result.current.isOpen).toBe(false);
  });

  it('跨过 1180px 时：宽屏偏好原样恢复，覆盖层状态不外泄', () => {
    const setNarrow = installMatchMedia(false);
    const { result } = renderHook(() => useResponsivePanel());

    // 宽屏下用户收起面板。
    act(() => result.current.setOpen(false));
    setNarrow(true);
    expect(result.current.isOpen).toBe(false);

    // 窄屏下打开覆盖层。
    act(() => result.current.setOpen(true));
    expect(result.current.isOpen).toBe(true);

    // 回到宽屏：恢复宽屏下的“收起”，而不是覆盖层的“打开”。
    setNarrow(false);
    expect(result.current).toMatchObject({ isOpen: false, isOverlay: false });

    // 宽屏打开后再变窄：覆盖层重新收起，宽屏偏好不变。
    act(() => result.current.setOpen(true));
    setNarrow(true);
    expect(result.current.isOpen).toBe(false);
    setNarrow(false);
    expect(result.current.isOpen).toBe(true);
  });

  it('没有 matchMedia 时按宽屏处理', () => {
    const { result } = renderHook(() => useResponsivePanel());
    expect(result.current.isOverlay).toBe(false);
  });
});

describe('覆盖层遮罩', () => {
  afterEach(cleanup);

  it('点击遮罩关闭面板', () => {
    const onClose = vi.fn();
    render(<PanelOverlayScrim onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: '关闭右侧面板' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('按 Esc 关闭面板，其他按键不关闭，卸载后不再监听', () => {
    const onClose = vi.fn();
    const { unmount } = render(<PanelOverlayScrim onClose={onClose} />);
    fireEvent.keyDown(window, { key: 'Enter' });
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    unmount();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
