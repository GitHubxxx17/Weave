import { useEffect } from 'react';

function isMacPlatform(): boolean {
  return typeof navigator !== 'undefined' && /mac|iphone|ipad/i.test(navigator.platform);
}

/** Label shown next to the menu item: ⌘F on macOS, Ctrl+F elsewhere. */
export function findShortcutLabel(): string {
  return isMacPlatform() ? '⌘F' : 'Ctrl+F';
}

/**
 * Open conversation find on ⌘F / Ctrl+F while the workbench is visible.
 * The shortcut also fires inside inputs and textareas (the composer is the
 * usual focus) and always suppresses the browser's own find bar, so Desktop
 * and browser mode behave the same. Trade-off: the browser's page find is
 * unavailable inside the workbench view; other views keep it.
 */
export function useFindShortcut(enabled: boolean, onFind: () => void): void {
  useEffect(() => {
    if (!enabled) return undefined;
    const mac = isMacPlatform();
    const listener = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.altKey || event.shiftKey) return;
      if (event.key.toLowerCase() !== 'f') return;
      if (mac ? !event.metaKey || event.ctrlKey : !event.ctrlKey || event.metaKey) return;
      event.preventDefault();
      onFind();
    };
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, [enabled, onFind]);
}
