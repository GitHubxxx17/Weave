import type { AgentToolAuthority, ResolvedTaskAgent } from '@weave/runtime';

/** What the Server adds to the system prompt of one run that uses a custom Agent. */
export interface BoundAgentPrompt {
  readonly id: string;
  readonly displayName: string;
  readonly prompt: string;
}

const prompts = new WeakMap<AgentToolAuthority, BoundAgentPrompt>();

/**
 * Pairs a run's tool authority with the Agent text resolved when the run was
 * admitted. The prompt is read back from here, not from the definition files
 * again, so a child in a worktree and its parent apply the same text.
 */
export function bindAgentPrompt(
  token: AgentToolAuthority,
  agent: Pick<ResolvedTaskAgent, 'ref' | 'displayName' | 'prompt'>,
): void {
  prompts.set(token, { id: agent.ref.id, displayName: agent.displayName, prompt: agent.prompt });
}

export function boundAgentPrompt(
  token: AgentToolAuthority | undefined,
): BoundAgentPrompt | undefined {
  return token === undefined ? undefined : prompts.get(token);
}
