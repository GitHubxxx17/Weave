/** 终端选区发送到对话输入框时的文本整理。 */

export const TERMINAL_SEND_LIMIT = 16_000;

/** 去掉行尾空格、统一换行；返回 `undefined` 表示选区没有可发送内容。 */
export function normalizeTerminalSelection(selection: string): string | undefined {
  const text = selection
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/, ''))
    .join('\n');
  return text.trim() === '' ? undefined : text;
}

/** 围栏至少比选区里最长的连续反引号多一个，且不少于三个。 */
function fenceFor(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  return '`'.repeat(Math.max(3, longest + 1));
}

/** 生成追加到草稿末尾的块：来源行、可选的截断提示、`text` 代码块。 */
export function formatTerminalSelection(
  selection: string,
  cwd: string | undefined,
): string | undefined {
  const normalized = normalizeTerminalSelection(selection);
  if (normalized === undefined) return undefined;
  const truncated = normalized.length > TERMINAL_SEND_LIMIT;
  const body = truncated ? normalized.slice(-TERMINAL_SEND_LIMIT) : normalized;
  const fence = fenceFor(body);
  const source = cwd === undefined || cwd === '' ? '终端输出：' : `终端输出（${cwd}）：`;
  const lines = [source];
  if (truncated)
    lines.push(`（已截断，仅保留最后 ${TERMINAL_SEND_LIMIT.toLocaleString('en-US')} 个字符）`);
  lines.push(`${fence}text`, body, fence);
  return lines.join('\n');
}

/** 草稿原有内容保留，与新块之间空一行。 */
export function appendToDraft(current: string, block: string): string {
  return current === '' ? block : `${current.replace(/\s+$/, '')}\n\n${block}`;
}
