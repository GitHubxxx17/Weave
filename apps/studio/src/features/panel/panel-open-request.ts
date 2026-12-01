/**
 * 让面板之外的界面（对话里的卡片、标题栏标记）请求打开右侧面板的某个标签。
 * 标签布局状态在 PanelContainer 内部，这里只传递“打开某类面板”的请求。
 */
type PanelOpenListener = (kind: string) => void;

const listeners = new Set<PanelOpenListener>();

export function requestOpenPanel(kind: string): void {
  for (const listener of [...listeners]) listener(kind);
}

export function onOpenPanelRequest(listener: PanelOpenListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
