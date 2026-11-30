import type { LlmClient, LlmProviderDescriptor } from '@weave/llm';
import { AgentRunError, type AgentRunnerOptions } from '../agent-types.js';

/** Context window used when a Provider descriptor does not declare one. */
const defaultContextWindowTokens = 128_000;

/** Provider sources shared by the Agent Runner and the context compactor. */
export type LlmSourceOptions = Pick<AgentRunnerOptions, 'llm' | 'llmRegistry' | 'context'>;

export function resolveLlmProvider(
  options: LlmSourceOptions,
  provider: string,
): { readonly client: LlmClient; readonly descriptor: LlmProviderDescriptor | undefined } {
  const registry = options.llmRegistry;
  if (registry !== undefined) {
    const client = registry.get(provider);
    if (client === undefined) {
      throw new AgentRunError(
        'agent-provider-unavailable',
        `LLM provider "${provider}" is not configured`,
      );
    }
    return { client, descriptor: registry.getDescriptor(provider) };
  }
  if (options.llm !== undefined) {
    return { client: options.llm, descriptor: undefined };
  }
  throw new AgentRunError('agent-provider-unavailable', 'No LLM provider is configured');
}

/** Resolves the context window for one Provider, descriptor first then default. */
export function resolveContextWindowTokens(
  options: LlmSourceOptions,
  descriptor: LlmProviderDescriptor | undefined,
): number {
  const configured = descriptor?.contextWindowTokens;
  if (configured !== undefined && Number.isFinite(configured) && configured > 0) {
    return configured;
  }
  return options.context?.defaultWindowTokens ?? defaultContextWindowTokens;
}
