// Banneret Hub: the sidebar's Needs you opens the Orchestrator surface on its Work tab, in the person's main
// orchestrator thread. A workspace with no live main orchestrator keeps the Needs you page, which is the only
// place its Needs you rows are then listed.
import { useNavigate } from "@tanstack/react-router";

import { useQuietThreadShell } from "../../state/entities";
import { relayKey, type RelayTarget } from "../enrolmentStore";
import { isInactiveDesignation } from "../OrchestratorMarker";
import { useOrchestrators } from "../orchestratorStore";
import { showOrchestratorWork } from "./surface";

/** A function that opens Needs you in the orchestrator surface, or null when there is no main orchestrator. */
export function useOpenNeedsInOrchestrator(target: RelayTarget | null) {
  const navigate = useNavigate();
  const main = useOrchestrators((state) =>
    target === null ? null : (state.byRelay[relayKey(target)]?.main ?? null),
  );
  const ref =
    target !== null && main !== null
      ? { environmentId: target.environmentId, threadId: main }
      : null;
  const shell = useQuietThreadShell(ref);
  if (target === null || ref === null || shell === null || isInactiveDesignation(shell))
    return null;
  return () => {
    void navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: ref.environmentId, threadId: ref.threadId },
    });
    showOrchestratorWork(ref, { relayOrigin: target.relayOrigin });
  };
}
