import { threadPlace } from "./inWorkspace";
// Banneret Hub: the sidebar's Needs you opens the Orchestrator surface on its Work tab, in the person's main
// orchestrator thread. With no live main orchestrator it opens the setup card ("Set up orchestrator") instead of a
// Needs you page. Only where orchestrators are off for the workspace is there no surface to open, and the sidebar
// keeps the page for that case.
import { useNavigate } from "@tanstack/react-router";

import { useQuietThreadShell } from "../../state/entities";
import { relayKey, type RelayTarget } from "../enrolmentStore";
import { useFeature } from "../featuresStore";
import { isInactiveDesignation } from "../OrchestratorMarker";
import { openSetupFor } from "../OrchestratorSetup";
import { useOrchestrators } from "../orchestratorStore";
import { scopeOf } from "../threadMenu";
import { showOrchestratorWork } from "./surface";

/** Opens Needs you in the surface, or the setup card; null only where orchestrators are off. */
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
  const scope = target === null ? null : scopeOf(target.environmentId, target.relayOrigin);
  const on = useFeature(target?.environmentId, scope?.workspaceId ?? null, "orchestrators");
  if (target === null) return null;
  if (
    ref === null ||
    shell === null ||
    isInactiveDesignation(shell) ||
    !scope ||
    threadPlace(
      ref.environmentId,
      ref.threadId,
      scope.workspaceId === "personal" ? null : scope.workspaceId,
    ) !== "here"
  )
    return on && scope ? () => openSetupFor(scope) : null;
  return () => {
    if (
      threadPlace(
        ref.environmentId,
        ref.threadId,
        scope.workspaceId === "personal" ? null : scope.workspaceId,
      ) !== "here"
    )
      return;
    void navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: ref.environmentId, threadId: ref.threadId },
    });
    showOrchestratorWork(ref, { relayOrigin: target.relayOrigin });
  };
}
