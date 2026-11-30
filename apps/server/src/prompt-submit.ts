import { promptSubmitHook } from '@weave/plugin';
import { userMessageText } from '@weave/plugin-builtins';
import { AgentExecutionError, type AgentExecutionInput, type Runtime } from '@weave/runtime';
import { getServerGeneration } from './runtime.js';

/**
 * Offers a user message to the `weave.prompt.submit` hook of the current
 * Generation before the Server accepts it. A refusal becomes
 * `execution-hook-blocked`, so nothing is recorded and the user sees the
 * reason; context a handler attaches is kept by that handler for the turn.
 */
export async function submitPromptToHooks(
  runtime: Runtime,
  sessionId: string,
  input: AgentExecutionInput,
): Promise<void> {
  const hooks = getServerGeneration(runtime)?.resources.kernel.hooks;
  if (hooks === undefined || hooks.count(promptSubmitHook) === 0) return;
  const outcome = await hooks.runWrap(
    promptSubmitHook,
    { sessionId, text: userMessageText(input.userMessage) },
    () => Promise.resolve({ action: 'allow' as const, context: [] as readonly string[] }),
  );
  if (outcome.action === 'block') {
    throw new AgentExecutionError('execution-hook-blocked', outcome.reason);
  }
}
