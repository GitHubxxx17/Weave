/** Reasoning of consecutive model steps is separated by one blank line. */
export const reasoningStepSeparator = '\n\n';

/** Appends one model step's reasoning; an empty step adds nothing, not even a separator. */
export function appendStepReasoning(accumulated: string, step: string): string {
  if (step === '') return accumulated;
  return accumulated === '' ? step : `${accumulated}${reasoningStepSeparator}${step}`;
}

/** Splits the stored reasoning back into its step paragraphs. */
export function splitReasoningSteps(reasoning: string): readonly string[] {
  return reasoning
    .split(/\n{2,}/)
    .map((part) => part.trim())
    .filter((part) => part !== '');
}
