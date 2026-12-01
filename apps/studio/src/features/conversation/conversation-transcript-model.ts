import { getConversationRow } from './conversation-model.js';
import type { ConversationSnapshot } from './conversation-types.js';
import type { ToolStepData } from './tool-step.js';

export interface TranscriptOptions {
  readonly reasoning: boolean;
  readonly tools: boolean;
}

export const defaultTranscriptOptions: TranscriptOptions = { reasoning: false, tools: false };

export interface TranscriptTool {
  readonly summary: string;
  readonly failed: boolean;
}

export interface TranscriptMessage {
  readonly id: string;
  readonly speaker: '你' | 'Weave Agent';
  readonly time: string;
  readonly text: string;
  /** Reasoning paragraphs, shown before the answer. Empty when excluded. */
  readonly reasoning: readonly string[];
  readonly tools: readonly TranscriptTool[];
}

const argumentKeys = [
  'path',
  'file_path',
  'filePath',
  'command',
  'cmd',
  'query',
  'pattern',
  'url',
  'name',
  'prompt',
  'description',
];

function oneLine(value: string, limit = 80): string {
  const line = value.replace(/\s+/g, ' ').trim();
  return line.length > limit ? `${line.slice(0, limit - 1)}…` : line;
}

/** The argument that best explains the call's intent: a path, command, query or URL. */
function argumentHint(argumentsText: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(argumentsText);
  } catch {
    return oneLine(argumentsText);
  }
  if (typeof parsed !== 'object' || parsed === null) return '';
  const record = parsed as Record<string, unknown>;
  for (const key of argumentKeys) {
    const value = record[key];
    if (typeof value === 'string' && value.trim() !== '') return oneLine(value);
  }
  const first = Object.values(record).find(
    (value): value is string => typeof value === 'string' && value.trim() !== '',
  );
  return first === undefined ? '' : oneLine(first);
}

export function toolSummary(tool: Pick<ToolStepData, 'name' | 'arguments'>): string {
  const hint = argumentHint(tool.arguments);
  return hint === '' ? `工具 ${tool.name}` : `工具 ${tool.name}（${hint}）`;
}

/**
 * The stored reasoning of a multi-step answer is the model steps' reasoning
 * concatenated without a separator, which leaves "in parallel.Let me". The
 * row cannot say where the steps meet, so a sentence end glued to a capital
 * letter is treated as a step boundary here (view and export only; storage is
 * unchanged).
 */
export function reasoningParagraphs(reasoning: string): readonly string[] {
  return reasoning
    .replace(/([.!?。！？])(?=[A-Z])/g, '$1\n\n')
    .split(/\n{2,}/)
    .map((part) => part.trim())
    .filter((part) => part !== '');
}

function clock(occurredAt: string): string {
  const date = new Date(occurredAt);
  if (occurredAt === '' || Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
}

export function transcriptMessages(
  snapshot: ConversationSnapshot,
  options: TranscriptOptions,
): readonly TranscriptMessage[] {
  const messages: TranscriptMessage[] = [];
  for (const id of snapshot.rowIds) {
    const row = getConversationRow(snapshot, id);
    if (row === undefined) continue;
    messages.push({
      id,
      speaker: row.role === 'user' ? '你' : 'Weave Agent',
      time: clock(row.occurredAt),
      text: row.text,
      reasoning: options.reasoning ? reasoningParagraphs(row.reasoning) : [],
      tools: options.tools
        ? row.tools.map((tool) => ({
            summary: toolSummary(tool),
            failed: tool.status === 'failed',
          }))
        : [],
    });
  }
  return messages;
}

/** Markdown export; the same messages and options drive the on-screen view. */
export function transcriptMarkdown(messages: readonly TranscriptMessage[]): string {
  return messages
    .map((message) => {
      const blocks = [`## ${message.speaker}${message.time === '' ? '' : ` · ${message.time}`}`];
      if (message.reasoning.length > 0) {
        blocks.push(
          [
            '> 思考',
            ...message.reasoning.flatMap((part) => [
              '>',
              ...part.split('\n').map((line) => `> ${line}`),
            ]),
          ].join('\n'),
        );
      }
      if (message.text !== '') blocks.push(message.text);
      if (message.tools.length > 0) {
        blocks.push(
          message.tools
            .map((tool) => `- ${tool.summary}${tool.failed ? '（失败）' : ''}`)
            .join('\n'),
        );
      }
      return blocks.join('\n\n');
    })
    .join('\n\n');
}

export function conversationTranscript(
  snapshot: ConversationSnapshot,
  options: TranscriptOptions = defaultTranscriptOptions,
): string {
  return transcriptMarkdown(transcriptMessages(snapshot, options));
}
