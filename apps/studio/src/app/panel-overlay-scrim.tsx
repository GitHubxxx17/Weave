import { useEffect, type ReactElement } from 'react';

export interface PanelOverlayScrimProps {
  readonly onClose: () => void;
}

/** Dims the conversation behind the overlay panel; a click or Esc closes the panel. */
export function PanelOverlayScrim({ onClose }: PanelOverlayScrimProps): ReactElement {
  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent): void {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        onClose();
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  return (
    <button
      className="activity-panel-scrim"
      type="button"
      aria-label="关闭右侧面板"
      onClick={onClose}
    />
  );
}
