import { describe, expect, it } from 'vitest';
import {
  executionContextKey,
  executionContextLabel,
  executionContextsSchema,
  executionContextSummariesSchema,
  mcpResourceChipLabel,
} from '../src/features/file-context/execution-context-types.js';

const resource = (uri: string, serverId = 'docs') => ({ kind: 'mcp-resource', serverId, uri });

describe('execution context types', () => {
  it('mirrors the Server rules for MCP resources', () => {
    expect(executionContextsSchema.safeParse([resource('a://1'), resource('a://2')]).success).toBe(
      true,
    );
    expect(executionContextsSchema.safeParse([resource('a://1'), resource('a://1')]).success).toBe(
      false,
    );
    expect(
      executionContextsSchema.safeParse([1, 2, 3, 4, 5].map((n) => resource(`a://${String(n)}`)))
        .success,
    ).toBe(false);
    expect(
      executionContextsSchema.safeParse([{ kind: 'mcp-resource', serverId: 'docs' }]).success,
    ).toBe(false);
    expect(executionContextKey(resource('a://1') as never)).not.toBe(
      executionContextKey(resource('a://1', 'other') as never),
    );
  });

  it('labels chips and parses attachment summaries with the service and URI', () => {
    expect(mcpResourceChipLabel('file:///docs/readme.md')).toBe('MCP 资源 · readme.md');
    expect(executionContextLabel({ kind: 'git-changes' })).toBe('Git 变更');
    expect(
      executionContextSummariesSchema.parse([
        {
          kind: 'mcp-resource',
          serverId: 'docs',
          uri: 'a://1',
          capturedAt: '2026-11-30T10:00:00.000Z',
          byteLength: 5,
          truncated: false,
        },
      ]),
    ).toHaveLength(1);
  });
});
