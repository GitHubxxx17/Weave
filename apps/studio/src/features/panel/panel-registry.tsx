import { type ReactElement } from 'react';
import {
  Coins,
  FileText,
  FolderTree,
  Gauge,
  GitBranch,
  Globe,
  LayoutGrid,
  ListChecks,
  ListTree,
  SquareTerminal,
  Wrench,
  type LucideIcon,
} from 'lucide-react';

import type { PanelContext } from './panel-data.js';
import { OverviewPanel } from './overview-panel.js';
import { FilesPanel } from './files-panel.js';
import { ToolsPanel } from './tools-panel.js';
import { UsagePanel } from './usage-panel.js';
import { ContextPanel } from './context-panel.js';
import { PlanPanel } from './plan-panel.js';
import { PreviewPanel } from './preview-panel.js';
import { TerminalPanel } from './terminal-panel.js';
import { FileTreePanel } from '../files-tree/file-tree-panel.js';
import { GitPanel } from '../git/git-panel.js';
import { TasksPanel } from '../tasks/task-panel.js';

/** Every side-panel kind. */
export type BuiltinPanelKind =
  | 'overview'
  | 'files'
  | 'explorer'
  | 'tools'
  | 'usage'
  | 'context'
  | 'plan'
  | 'preview'
  | 'terminal'
  | 'git'
  | 'tasks';

export type PanelKind = BuiltinPanelKind;

export interface PanelDescriptor {
  readonly kind: PanelKind;
  readonly label: string;
  readonly Icon: LucideIcon;
  /** Opened in the default layout and shown without a close button. */
  readonly defaultPinned: boolean;
  /** Listed but disabled in the add menu; cannot be opened yet. */
  readonly comingSoon: boolean;
  /**
   * Keep the panel mounted while another tab is active (hidden, not
   * unmounted). Needed by panels with live content such as the preview
   * iframe, so switching tabs does not reload or reset them.
   */
  readonly keepAlive: boolean;
  /**
   * Allow more than one open tab of this kind. A multi-instance kind opens a
   * fresh tab (its own pty or iframe) every time it is added; a
   * single-instance kind is focused instead of duplicated.
   */
  readonly multi: boolean;
  readonly render?: (context: PanelContext, instanceId: string) => ReactElement;
}

export const panelDescriptors: readonly PanelDescriptor[] = [
  {
    kind: 'overview',
    label: '概览',
    Icon: LayoutGrid,
    defaultPinned: true,
    comingSoon: false,
    keepAlive: false,
    multi: false,
    render: (context) => <OverviewPanel {...context} />,
  },
  {
    kind: 'explorer',
    label: '文件',
    Icon: FolderTree,
    defaultPinned: true,
    comingSoon: false,
    keepAlive: false,
    multi: false,
    render: (context) => (
      <FileTreePanel
        key={context.fileOwnerKey}
        projectId={context.projectId}
        onSetFolder={context.onSetFolder}
        onAddFile={context.onAddFile}
        selectedFiles={context.selectedFiles}
        onViewerFileChange={context.onViewerFileChange}
      />
    ),
  },
  {
    kind: 'files',
    label: '改动文件',
    Icon: FileText,
    defaultPinned: true,
    comingSoon: false,
    keepAlive: false,
    multi: false,
    render: (context) => <FilesPanel {...context} />,
  },
  {
    kind: 'tools',
    label: '工具',
    Icon: Wrench,
    defaultPinned: true,
    comingSoon: false,
    keepAlive: false,
    multi: false,
    render: (context) => <ToolsPanel {...context} />,
  },
  {
    kind: 'usage',
    label: '用量',
    Icon: Coins,
    defaultPinned: true,
    comingSoon: false,
    keepAlive: false,
    multi: false,
    render: (context) => <UsagePanel {...context} />,
  },
  {
    kind: 'context',
    label: '上下文',
    Icon: Gauge,
    defaultPinned: true,
    comingSoon: false,
    keepAlive: false,
    multi: false,
    render: (context) => <ContextPanel {...context} />,
  },
  {
    kind: 'plan',
    label: '计划',
    Icon: ListChecks,
    defaultPinned: true,
    comingSoon: false,
    keepAlive: false,
    multi: false,
    render: (context) => <PlanPanel {...context} />,
  },
  {
    kind: 'preview',
    label: '预览',
    Icon: Globe,
    defaultPinned: false,
    comingSoon: false,
    keepAlive: true,
    multi: true,
    render: (_context, instanceId) => <PreviewPanel instanceId={instanceId} />,
  },
  {
    kind: 'terminal',
    label: '终端',
    Icon: SquareTerminal,
    defaultPinned: false,
    comingSoon: false,
    keepAlive: true,
    multi: true,
    render: (context) => (
      <TerminalPanel cwd={context.folderPath} onSendToChat={context.onSendTerminalToChat} />
    ),
  },
  {
    kind: 'git',
    label: 'Git',
    Icon: GitBranch,
    defaultPinned: false,
    comingSoon: false,
    keepAlive: false,
    multi: false,
    render: (context) => (
      <GitPanel
        projectId={context.projectId}
        folderPath={context.folderPath}
        onSetFolder={context.onSetFolder}
        isRunning={context.isRunning}
      />
    ),
  },
  {
    kind: 'tasks',
    label: '子任务',
    Icon: ListTree,
    defaultPinned: false,
    comingSoon: false,
    keepAlive: false,
    multi: false,
    render: () => <TasksPanel />,
  },
];

const descriptorByKind = new Map(
  panelDescriptors.map((descriptor) => [descriptor.kind, descriptor]),
);

export function panelDescriptor(kind: PanelKind | 'plugin'): PanelDescriptor | undefined {
  return descriptorByKind.get(kind as PanelKind);
}

export function isPanelKind(value: string): value is PanelKind {
  return descriptorByKind.has(value as PanelKind);
}

/** Kinds opened in a fresh layout, in tab order. */
export const defaultPanelKinds: readonly PanelKind[] = panelDescriptors
  .filter((descriptor) => descriptor.defaultPinned)
  .map((descriptor) => descriptor.kind);
