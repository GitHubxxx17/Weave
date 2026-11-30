# 终端选中内容发送到对话设计

日期：2026-11-30

## 评审结论

来自任务说明的产品决定：

1. 入口：xterm 有选区时，终端面板右上角出现“发送到对话”按钮；快捷键 `⌘⇧L`（Windows/Linux `Ctrl+Shift+L`）只在终端获得焦点时生效。没有选区时按钮隐藏。
2. 插入方式：追加到当前显示会话输入框草稿末尾，不直接发送。格式为 `text` 代码块，前一行写来源（`终端输出（<cwd>）：`）。原有草稿保留，中间空一行。插入后焦点移到输入框，光标在末尾。
3. 长度：选区超过 16,000 个字符时只保留最后 16,000 个字符，并在代码块前注明“已截断，仅保留最后 16,000 个字符”。
4. 内容处理：去掉行尾空格，统一换行为 `\n`；选区含三个及以上反引号时，围栏比选区内最长反引号串多一个。
5. 会话归属：插入目标是点击时正在显示的会话；没有项目文件夹或没有会话（新会话草稿）时仍可插入。
6. 浏览器模式没有终端，不显示入口，行为不变。

自己的取舍：

- 不改任何契约（无 HTTP、事件、preload 变化）。`PanelContext` 新增可选回调 `onSendTerminalToChat`，仅 Studio 内部使用。
- 快捷键用 xterm 的 `attachCustomKeyEventHandler` 实现：只有终端获得焦点时才会收到按键，天然满足“仅终端聚焦生效”，并通过返回 `false` 阻止按键写入 pty。没有选区时快捷键不做事，按键仍被吞掉。
- 目标会话由 `useComposerDraft.setText` 在点击时解析（它写入当前 owner 的草稿），不需要在终端侧记录会话。
- 按钮用已有的 `--accent` / `--text-on-accent` / `--accent-dark`，不新增颜色变量；该配对已在对比度测试中。
- 截断提示用括号单独成行，放在来源行和代码块之间。
- 文本整理放进纯函数模块 `terminal-send.ts`，便于单测。

## 改动

- `apps/studio/src/features/panel/terminal-send.ts`：`formatTerminalSelection`、`appendToDraft`。
- `terminal-panel.tsx`：监听选区变化、按钮、快捷键。
- `panel-data.ts` / `panel-registry.tsx` / `App.tsx`：回调接线，插入后聚焦输入框并把光标移到末尾。
- `app.css`：`.terminal-send-button`。

## 不做

终端内容自动跟随发送、命令结果自动附加、终端多标签。
