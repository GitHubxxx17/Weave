import { useEffect, useRef, useState, type ReactElement, type RefObject } from 'react';
import { Check, PanelRight, Pin, PinOff, Plus, X } from 'lucide-react';

import type { PanelContext } from './panel-data.js';
import { PanelResizer } from './panel-resizer.js';
import {
  isPanelKind,
  panelDescriptor,
  panelDescriptors,
  type PanelDescriptor,
} from './panel-registry.js';
import { onOpenPanelRequest } from './panel-open-request.js';
import { ChartNoAxesCombined, Info, ListChecks, Table } from 'lucide-react';
import type { ComposerDraftController } from '../composer/use-composer-draft.js';
import type { PluginPanelsState } from './use-plugin-panels.js';
import type { PluginPanelDescriptor } from './plugin-panel-types.js';
import { DeclarativePluginPanel } from './declarative-plugin-panel.js';
import { usePanelTabs, type PanelTab } from './use-panel-tabs.js';
import { useTabListFade } from './use-tab-list-fade.js';

type OpenMenu = { readonly type: 'add' } | { readonly type: 'tab'; readonly id: string } | null;

/** The in-progress drag: which tab is moving and where it would drop. */
interface DragState {
  readonly dragId: string;
  readonly overId: string;
  readonly after: boolean;
}

interface LabeledTab {
  readonly tab: PanelTab;
  readonly descriptor: (Omit<PanelDescriptor, 'kind'> & { readonly kind: string }) | undefined;
  /** Display label; a kind with several open tabs is numbered, e.g. `终端 2`. */
  readonly label: string;
}

/** Pairs each tab with its descriptor and a display label, numbering duplicates. */
function labelTabs(
  tabs: readonly PanelTab[],
  plugins: readonly PluginPanelDescriptor[] = [],
): LabeledTab[] {
  const counts = new Map<string, number>();
  for (const tab of tabs) {
    counts.set(tab.kind, (counts.get(tab.kind) ?? 0) + 1);
  }
  const seen = new Map<string, number>();
  return tabs.map((tab) => {
    const plugin = plugins.find((p) => p.panelId === tab.id);
    const descriptor =
      tab.kind === 'plugin'
        ? {
            kind: 'plugin',
            label: plugin?.definition.title ?? tab.panelId ?? tab.id,
            Icon: pluginIcons[plugin?.definition.icon ?? 'info'],
            defaultPinned: false,
            comingSoon: false,
            keepAlive: false,
            multi: false,
          }
        : panelDescriptor(tab.kind);
    const ordinal = (seen.get(tab.kind) ?? 0) + 1;
    seen.set(tab.kind, ordinal);
    const base = descriptor?.label ?? tab.kind;
    const label = (counts.get(tab.kind) ?? 1) > 1 ? `${base} ${ordinal}` : base;
    return { tab, descriptor, label };
  });
}

const pluginIcons = { table: Table, chart: ChartNoAxesCombined, checklist: ListChecks, info: Info };

export interface PanelContainerProps {
  readonly pluginPanels?: PluginPanelsState;
  readonly composerDraft?: ComposerDraftController;
  readonly context: PanelContext;
  readonly collapsed: boolean;
  /** Hide the whole panel on other product pages without disposing its live tabs. */
  readonly routeHidden?: boolean;
  readonly width: number;
  readonly shellRef: RefObject<HTMLElement | null>;
  readonly conversationRef: RefObject<HTMLElement | null>;
  readonly onResize: (width: number) => void;
  readonly onCollapse: () => void;
}

/**
 * Standalone right-hand panel: a tab bar of pinnable panels, an add menu for
 * the rest, a resizer on its left edge, and the active panel's body. Which
 * tabs are open, pinned, and active is persisted for the whole app. Terminal
 * and preview panels can be opened more than once; each tab keeps its own
 * live content. When `collapsed`, the panel stays mounted but is hidden and
 * inert so the shell can animate it out and back.
 */
export function PanelContainer({
  context,
  pluginPanels,
  composerDraft,
  collapsed,
  routeHidden = false,
  width,
  shellRef,
  conversationRef,
  onResize,
  onCollapse,
}: PanelContainerProps): ReactElement {
  const tabs = usePanelTabs();
  const openTab = useRef(tabs.open);
  openTab.current = tabs.open;
  useEffect(
    () =>
      onOpenPanelRequest((kind) => {
        if (isPanelKind(kind)) openTab.current(kind);
      }),
    [],
  );
  const tablistRef = useRef<HTMLDivElement>(null);
  const tabFrameRef = useRef<HTMLDivElement>(null);
  useTabListFade(tabFrameRef, tablistRef, tabs.layout.tabs.length, collapsed || routeHidden);
  useEffect(() => {
    if (!collapsed && !routeHidden) {
      const active = tablistRef.current?.querySelector<HTMLButtonElement>(
        '[role="tab"][aria-selected="true"]',
      );
      active?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    }
  }, [tabs.layout.active, collapsed, routeHidden]);
  const [menu, setMenu] = useState<OpenMenu>(null);
  const [drag, setDrag] = useState<DragState | null>(null);
  const activeTab = tabs.layout.tabs.find((tab) => tab.id === tabs.layout.active);
  const activeDescriptor = activeTab === undefined ? undefined : panelDescriptor(activeTab.kind);

  const available = pluginPanels?.catalog?.panels ?? [];
  const activePlugin =
    activeTab?.kind === 'plugin' ? available.find((p) => p.panelId === activeTab.id) : undefined;
  const panelVisible = !collapsed && !routeHidden && activePlugin?.state === 'available';
  if (
    composerDraft !== undefined &&
    (activePlugin === undefined || pluginPanels?.catalog === undefined || !panelVisible)
  )
    composerDraft.invalidatePanel();
  return (
    <aside
      className="activity-panel"
      aria-label="运行活动"
      hidden={routeHidden}
      aria-hidden={collapsed || routeHidden || undefined}
      inert={collapsed || routeHidden}
    >
      {collapsed || routeHidden ? null : (
        <PanelResizer
          width={width}
          shellRef={shellRef}
          conversationRef={conversationRef}
          onResize={onResize}
        />
      )}
      {menu !== null ? (
        <button
          className="menu-scrim"
          type="button"
          aria-label="关闭菜单"
          onClick={() => setMenu(null)}
        />
      ) : null}
      <div className="panel-tabbar">
        <div ref={tabFrameRef} className="panel-tablist-frame">
          <div ref={tablistRef} className="panel-tablist" role="tablist" aria-label="面板标签">
            {labelTabs(tabs.layout.tabs, available).map(({ tab, descriptor, label }) => {
              if (descriptor === undefined) {
                return null;
              }
              const isActive = tab.id === tabs.layout.active;
              const isPinned = tabs.layout.pinned.includes(tab.id);
              const dropHint =
                drag !== null && drag.overId === tab.id && drag.dragId !== tab.id
                  ? drag.after
                    ? ' panel-tab-drop-after'
                    : ' panel-tab-drop-before'
                  : '';
              return (
                <div
                  className={`panel-tab${isActive ? ' panel-tab-active' : ''}${
                    drag?.dragId === tab.id ? ' panel-tab-dragging' : ''
                  }${dropHint}`}
                  key={tab.id}
                  draggable
                  onDragStart={(event) => {
                    event.dataTransfer.effectAllowed = 'move';
                    event.dataTransfer.setData('text/plain', tab.id);
                    setDrag({ dragId: tab.id, overId: tab.id, after: false });
                  }}
                  onDragOver={(event) => {
                    if (drag === null) {
                      return;
                    }
                    event.preventDefault();
                    event.dataTransfer.dropEffect = 'move';
                    const rect = event.currentTarget.getBoundingClientRect();
                    const after = event.clientX > rect.left + rect.width / 2;
                    setDrag((current) =>
                      current === null ? current : { ...current, overId: tab.id, after },
                    );
                  }}
                  onDrop={(event) => {
                    event.preventDefault();
                    if (drag !== null) {
                      tabs.reorder(drag.dragId, tab.id, drag.after);
                    }
                    setDrag(null);
                  }}
                  onDragEnd={() => setDrag(null)}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    setMenu({ type: 'tab', id: tab.id });
                  }}
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    className="panel-tab-button"
                    onClick={() => {
                      tabs.activate(tab.id);
                    }}
                  >
                    <descriptor.Icon aria-hidden="true" />
                    <span className="panel-tab-label">{label}</span>
                  </button>
                  {isPinned ? null : (
                    <button
                      type="button"
                      className="panel-tab-close"
                      aria-label={`关闭${label}`}
                      onClick={() => tabs.close(tab.id)}
                    >
                      <X aria-hidden="true" />
                    </button>
                  )}
                  {menu?.type === 'tab' && menu.id === tab.id ? (
                    <div
                      className="popup-menu panel-tab-menu"
                      role="menu"
                      aria-label={`${label}标签操作`}
                    >
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          tabs.togglePin(tab.id);
                          setMenu(null);
                        }}
                      >
                        <span className="menu-icon">
                          {isPinned ? <PinOff aria-hidden="true" /> : <Pin aria-hidden="true" />}
                        </span>
                        {isPinned ? '取消固定' : '固定'}
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        disabled={isPinned}
                        onClick={() => {
                          tabs.close(tab.id);
                          setMenu(null);
                        }}
                      >
                        <span className="menu-icon">
                          <X aria-hidden="true" />
                        </span>
                        关闭
                      </button>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
        <div className="panel-tabbar-actions">
          <div className="menu-anchor">
            <button
              className="icon-button"
              type="button"
              aria-label="添加面板"
              title="添加面板"
              aria-expanded={menu?.type === 'add'}
              onClick={() => setMenu(menu?.type === 'add' ? null : { type: 'add' })}
            >
              <Plus aria-hidden="true" />
            </button>
            {menu?.type === 'add' ? (
              <div
                className="popup-menu popup-menu-right panel-add-menu"
                role="menu"
                aria-label="添加面板"
              >
                {panelDescriptors.map((descriptor) => {
                  const isOpen = tabs.layout.tabs.some((tab) => tab.kind === descriptor.kind);
                  return (
                    <button
                      type="button"
                      role="menuitem"
                      key={descriptor.kind}
                      disabled={descriptor.comingSoon}
                      onClick={() => {
                        tabs.open(descriptor.kind);
                        setMenu(null);
                      }}
                    >
                      <span className="menu-icon">
                        <descriptor.Icon aria-hidden="true" />
                      </span>
                      <span className="panel-add-label">{descriptor.label}</span>
                      {descriptor.comingSoon ? (
                        <small className="panel-add-soon">即将推出</small>
                      ) : descriptor.multi ? (
                        <Plus className="menu-check" aria-hidden="true" />
                      ) : isOpen ? (
                        <Check className="menu-check" aria-hidden="true" />
                      ) : null}
                    </button>
                  );
                })}
                {available.length > 0 ? (
                  <div role="group" aria-label="插件面板">
                    {available.map((panel) => {
                      const Icon = pluginIcons[panel.definition.icon];
                      return (
                        <button
                          type="button"
                          role="menuitem"
                          key={panel.panelId}
                          disabled={panel.state !== 'available'}
                          onClick={() => {
                            tabs.openPlugin(panel.panelId);
                            setMenu(null);
                          }}
                        >
                          <span className="menu-icon">
                            <Icon aria-hidden="true" />
                          </span>
                          <span className="panel-add-label">{panel.definition.title}</span>
                          <small>
                            {panel.pluginName} · {panel.pluginId}
                          </small>
                        </button>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
          <button
            className="icon-button"
            type="button"
            aria-label="收起上下文"
            title="收起上下文"
            onClick={onCollapse}
          >
            <PanelRight aria-hidden="true" />
          </button>
        </div>
      </div>
      <div className="activity-body activity-scroll">
        {tabs.layout.tabs.map((tab) => {
          const descriptor = panelDescriptor(tab.kind);
          if (descriptor?.keepAlive !== true || descriptor.render === undefined) {
            return null;
          }
          const isActive = tab.id === tabs.layout.active;
          return (
            <div className="panel-pane" key={tab.id} hidden={!isActive}>
              {descriptor.render(context, tab.id)}
            </div>
          );
        })}
        {activeTab?.kind === 'plugin' ? (
          activePlugin !== undefined &&
          pluginPanels?.catalog !== undefined &&
          activePlugin.state === 'available' &&
          composerDraft !== undefined ? (
            <DeclarativePluginPanel
              key={activeTab.id}
              descriptor={activePlugin}
              authority={pluginPanels.catalog}
              owner={composerDraft.owner}
              visible={panelVisible}
              composer={composerDraft}
              onUnavailable={pluginPanels.refresh}
            />
          ) : (
            <p role="status">
              {pluginPanels === undefined || pluginPanels.status === 'loading'
                ? '正在解析插件面板'
                : '插件面板不可用'}
            </p>
          )
        ) : null}
        {activeDescriptor?.keepAlive === false
          ? (activeDescriptor.render?.(context, activeTab?.id ?? activeDescriptor.kind) ?? null)
          : null}
      </div>
    </aside>
  );
}
