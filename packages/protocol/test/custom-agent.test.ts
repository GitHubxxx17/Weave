import { describe, expect, it } from 'vitest';
import {
  agentAllowsTool,
  agentDefinitionSchema,
  agentIdSchema,
  agentTaskSpawnInputSchema,
  turnRequestMetadataSchema,
} from '../src/index.js';

describe('custom Agent definitions', () => {
  it('accepts a minimal definition and fills the optional text fields', () => {
    const parsed = agentDefinitionSchema.parse({ id: 'reviewer', displayName: '审查员' });
    expect(parsed).toEqual({ id: 'reviewer', displayName: '审查员', description: '', prompt: '' });
    expect(parsed.tools).toBeUndefined();
  });

  it('rejects the reserved default id, bad ids and unknown fields', () => {
    expect(agentIdSchema.safeParse('weave').success).toBe(false);
    expect(agentIdSchema.safeParse('Bad_Id').success).toBe(false);
    expect(agentIdSchema.safeParse('a--b').success).toBe(false);
    expect(
      agentDefinitionSchema.safeParse({ id: 'ok', displayName: 'x', permissionMode: 'yolo' })
        .success,
    ).toBe(false);
  });

  it('requires a provider when a model is given', () => {
    expect(
      agentDefinitionSchema.safeParse({ id: 'ok', displayName: 'x', model: 'm' }).success,
    ).toBe(false);
    expect(
      agentDefinitionSchema.safeParse({ id: 'ok', displayName: 'x', provider: 'p', model: 'm' })
        .success,
    ).toBe(true);
  });

  it('matches exact tool names and prefix patterns; an absent list allows everything', () => {
    expect(agentAllowsTool(undefined, 'run_command')).toBe(true);
    expect(agentAllowsTool([], 'read_file')).toBe(false);
    expect(agentAllowsTool(['read_file', 'mcp_*'], 'read_file')).toBe(true);
    expect(agentAllowsTool(['read_file', 'mcp_*'], 'mcp_docs_search')).toBe(true);
    expect(agentAllowsTool(['read_file', 'mcp_*'], 'read_file_x')).toBe(false);
    expect(agentAllowsTool(['read_file'], 'grep')).toBe(false);
  });

  it('keeps old spawn input and request metadata valid and accepts the new fields', () => {
    expect(agentTaskSpawnInputSchema.parse({ title: 't', prompt: 'p' })).not.toHaveProperty(
      'agent',
    );
    expect(
      agentTaskSpawnInputSchema.parse({ title: 't', prompt: 'p', agent: 'reviewer' }).agent,
    ).toBe('reviewer');
    const base = { provider: 'p', model: 'm', permissionMode: 'ask' };
    expect(turnRequestMetadataSchema.safeParse(base).success).toBe(true);
    expect(
      turnRequestMetadataSchema.safeParse({ ...base, agent: { id: 'reviewer' } }).success,
    ).toBe(true);
    expect(
      turnRequestMetadataSchema.safeParse({ ...base, agent: { id: 'reviewer', digest: 'x' } })
        .success,
    ).toBe(false);
  });

  it('accepts the delegation switch as auto or off and rejects anything else', () => {
    const base = { provider: 'p', model: 'm', permissionMode: 'ask' };
    expect(turnRequestMetadataSchema.parse(base)).not.toHaveProperty('delegation');
    for (const delegation of ['auto', 'off'])
      expect(turnRequestMetadataSchema.parse({ ...base, delegation })).toMatchObject({
        delegation,
      });
    for (const delegation of ['on', 'AUTO', true, '', null])
      expect(turnRequestMetadataSchema.safeParse({ ...base, delegation }).success).toBe(false);
  });
});
