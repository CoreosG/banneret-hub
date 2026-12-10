// Banneret Hub: the Subagents tab does not open by itself on an orchestrator thread (main or project). It
// delegates all the time, and its Orchestrator surface already lists its agents. Opening the tab by hand
// is untouched.

/**
 * The user-action revision a proactive offer of the Subagents tab is made with. No thread holds -1, so on
 * an orchestrator thread the right panel store records the agents as already offered and opens nothing.
 */
export function subagentsOfferRevisionFor(orchestrator: boolean, revision: number): number {
  return orchestrator ? -1 : revision;
}
