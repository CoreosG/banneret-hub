// Banneret Hub: what the agent is told after a provider switch. It stands alone so evals can load it.

/** It travels as outside context, so it only informs. */
export function switchNoteText(input: {
  readonly from: string;
  readonly resumed: boolean;
  readonly noteIndex: boolean;
}) {
  const history = input.resumed
    ? `Banneret Hub: since you last ran, this thread ran on ${input.from}. Those messages are history.`
    : `Banneret Hub: you continue a thread that ran on ${input.from}. Earlier messages are history.`;
  const index = input.noteIndex
    ? " Use the accompanying private Banneret memory index for the person's confirmed rules and notes."
    : "";
  return `${history} Your own instruction files apply.${index}`;
}
