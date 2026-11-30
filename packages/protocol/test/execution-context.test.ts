import { describe, expect, it } from 'vitest';
import {
  executionContextKey,
  executionContextsSchema,
  executionContextSummarySchema,
} from '../src/index.js';

const resource = (uri: string, serverId = 'docs') => ({ kind: 'mcp-resource', serverId, uri });

describe('MCP resource contexts', () => {
  it('accepts up to four distinct resources next to git changes and the project tree', () => {
    const contexts = [
      { kind: 'git-changes' },
      { kind: 'project-tree' },
      resource('a://1'),
      resource('a://2'),
      resource('a://1', 'other'),
      resource('a://3'),
    ];
    expect(executionContextsSchema.safeParse(contexts).success).toBe(true);
    expect(executionContextKey(resource('a://1'))).not.toBe(
      executionContextKey(resource('a://1', 'other')),
    );
  });

  it.each([
    ['duplicate resources', [resource('a://1'), resource('a://1')]],
    ['five resources', [1, 2, 3, 4, 5].map((n) => resource(`a://${n}`))],
    ['missing uri', [{ kind: 'mcp-resource', serverId: 'docs' }]],
    ['bad server id', [resource('a://1', 'Bad Id')]],
    ['extra field', [{ ...resource('a://1'), name: 'x' }]],
    ['empty uri', [resource('')]],
    ['uri with NUL', [resource('a://\0')]],
    ['duplicate git changes', [{ kind: 'git-changes' }, { kind: 'git-changes' }]],
  ])('rejects %s', (_name, contexts) => {
    expect(executionContextsSchema.safeParse(contexts).success).toBe(false);
  });

  it('carries the server and URI in an attachment summary', () => {
    expect(
      executionContextSummarySchema.parse({
        kind: 'mcp-resource',
        serverId: 'docs',
        uri: 'a://1',
        capturedAt: '2026-11-30T10:00:00.000Z',
        byteLength: 3,
        truncated: false,
      }),
    ).toMatchObject({ serverId: 'docs', uri: 'a://1' });
  });
});
