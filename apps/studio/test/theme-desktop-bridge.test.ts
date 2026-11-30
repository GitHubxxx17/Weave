// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  setThemePreference,
  startThemeSync,
  themeStorageKey,
} from '../src/features/settings/theme.js';

let systemDark = false;

beforeEach(() => {
  systemDark = false;
  window.matchMedia = (() => ({
    get matches() {
      return systemDark;
    },
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })) as unknown as typeof window.matchMedia;
});

afterEach(() => {
  localStorage.clear();
  delete window.weaveDesktop;
  delete document.documentElement.dataset.theme;
  document.documentElement.style.colorScheme = '';
});

function installBridge(setTheme: (preference: 'system' | 'light' | 'dark') => void): void {
  window.weaveDesktop = { isDesktop: true, serverUrl: 'http://127.0.0.1:1', setTheme };
}

describe('Desktop 主题桥', () => {
  it('startThemeSync 初次应用时传入偏好，而不是解析结果', () => {
    const setTheme = vi.fn();
    installBridge(setTheme);
    systemDark = true;
    const stop = startThemeSync(document.documentElement);
    expect(setTheme).toHaveBeenCalledExactlyOnceWith('system');
    expect(document.documentElement.dataset.theme).toBe('dark');
    stop();

    localStorage.setItem(themeStorageKey, 'light');
    setTheme.mockClear();
    startThemeSync(document.documentElement)();
    expect(setTheme).toHaveBeenCalledExactlyOnceWith('light');
  });

  it('setThemePreference 把新偏好传给桥', () => {
    const setTheme = vi.fn();
    installBridge(setTheme);
    setThemePreference(document.documentElement, 'dark');
    setThemePreference(document.documentElement, 'system');
    expect(setTheme.mock.calls).toEqual([['dark'], ['system']]);
  });

  it('其他窗口的 storage 事件同步时传给桥，无关的键不触发', () => {
    const setTheme = vi.fn();
    installBridge(setTheme);
    const stop = startThemeSync(document.documentElement);
    setTheme.mockClear();

    localStorage.setItem(themeStorageKey, 'dark');
    window.dispatchEvent(new StorageEvent('storage', { key: themeStorageKey, newValue: 'dark' }));
    expect(setTheme).toHaveBeenCalledExactlyOnceWith('dark');

    window.dispatchEvent(new StorageEvent('storage', { key: 'other', newValue: 'x' }));
    expect(setTheme).toHaveBeenCalledTimes(1);
    stop();
  });

  it('没有桥或没有 setTheme 时不报错，主题照常应用', () => {
    const root = document.documentElement;
    expect(() => setThemePreference(root, 'dark')).not.toThrow();
    expect(root.dataset.theme).toBe('dark');

    window.weaveDesktop = { isDesktop: true, serverUrl: 'http://127.0.0.1:1' };
    expect(() => startThemeSync(root)()).not.toThrow();
    expect(() => setThemePreference(root, 'light')).not.toThrow();
    expect(root.dataset.theme).toBe('light');
  });

  it('桥抛错不影响主题应用', () => {
    installBridge(() => {
      throw new Error('ipc closed');
    });
    expect(() => setThemePreference(document.documentElement, 'dark')).not.toThrow();
    expect(document.documentElement.dataset.theme).toBe('dark');
  });

  describe('端口变化后从 Desktop 记录恢复主题', () => {
    function installBridgeWithInitialTheme(initialTheme: unknown, setTheme = vi.fn()) {
      window.weaveDesktop = {
        isDesktop: true,
        serverUrl: 'http://127.0.0.1:1',
        setTheme,
        initialTheme,
      } as unknown as typeof window.weaveDesktop;
      return setTheme;
    }

    it('localStorage 有记录时以它为准，不被桥覆盖', () => {
      localStorage.setItem(themeStorageKey, 'light');
      const setTheme = installBridgeWithInitialTheme('dark');
      startThemeSync(document.documentElement)();
      expect(document.documentElement.dataset.theme).toBe('light');
      expect(localStorage.getItem(themeStorageKey)).toBe('light');
      expect(setTheme).toHaveBeenCalledExactlyOnceWith('light');
    });

    it('localStorage 没有记录而桥提供了初始主题时采用它并写回 localStorage', () => {
      const setTheme = installBridgeWithInitialTheme('dark');
      startThemeSync(document.documentElement)();
      expect(document.documentElement.dataset.theme).toBe('dark');
      expect(localStorage.getItem(themeStorageKey)).toBe('dark');
      // 写回主进程的是恢复后的深色，而不是默认的 system。
      expect(setTheme).toHaveBeenCalledExactlyOnceWith('dark');
    });

    it('localStorage 记录非法时同样采用桥的初始主题', () => {
      localStorage.setItem(themeStorageKey, 'purple');
      installBridgeWithInitialTheme('light');
      startThemeSync(document.documentElement)();
      expect(localStorage.getItem(themeStorageKey)).toBe('light');
    });

    it('两者都没有时跟随系统，且不写 localStorage', () => {
      systemDark = true;
      const setTheme = installBridgeWithInitialTheme(undefined);
      startThemeSync(document.documentElement)();
      expect(document.documentElement.dataset.theme).toBe('dark');
      expect(localStorage.getItem(themeStorageKey)).toBeNull();
      expect(setTheme).toHaveBeenCalledExactlyOnceWith('system');
    });

    it('桥的初始主题不是已知偏好时忽略', () => {
      installBridgeWithInitialTheme('purple');
      startThemeSync(document.documentElement)();
      expect(localStorage.getItem(themeStorageKey)).toBeNull();
    });

    it('浏览器模式（没有桥）行为不变', () => {
      startThemeSync(document.documentElement)();
      expect(localStorage.getItem(themeStorageKey)).toBeNull();
      expect(document.documentElement.dataset.theme).toBe('light');
    });
  });
});
