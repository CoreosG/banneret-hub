// Banneret Hub: what the agent is told after a provider switch. It stands alone so evals can load it.

/** It travels as outside context, so it only informs. */
export function switchNoteText(input: {
  readonly from: string;
  readonly resumed: boolean;
  readonly noteIndex: boolean;
  /** A summary of this chat's working state goes with the note. */
  readonly chatSummary?: boolean;
}) {
  const history = input.resumed
    ? `Banneret Hub: since you last ran, this thread ran on ${input.from}. Those messages are history.`
    : `Banneret Hub: you continue a thread that ran on ${input.from}. Earlier messages are history.`;
  const index = input.noteIndex
    ? " Use the accompanying private Banneret memory index for the person's confirmed rules and notes."
    : "";
  const summary = input.chatSummary ? " A summary of this chat's working state follows." : "";
  return `${history} Your own instruction files apply.${index}${summary}`;
}
