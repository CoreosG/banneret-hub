// Banneret Hub: the sidebar's Needs you opens the Orchestrator surface on its Work tab, in the person's main
// orchestrator thread. With no live main orchestrator it opens the setup card ("Set up orchestrator") instead of a
// Needs you page. Only where orchestrators are off for the workspace is there no surface to open, and the sidebar
// keeps the page for that case.
import { useNavigate } from "@tanstack/react-router";

import { useQuietThreadShell } from "../../state/entities";
import { useConnectedEnvironmentIds } from "../../state/environments";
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
  const designation = useOrchestrators((state) =>
    target === null ? null : state.byRelay[relayKey(target)],
  );
  const connected = useConnectedEnvironmentIds();
  const away = designation?.elsewhere?.find((row) => row.role === "main");
  const main = designation?.main;
  const ref =
    target !== null && main
      ? { environmentId: target.environmentId, threadId: main }
      : away && connected.includes(away.environmentId)
        ? { environmentId: away.environmentId, threadId: away.threadId }
        : null;
  const shell = useQuietThreadShell(ref);
  const scope = target === null ? null : scopeOf(target.environmentId, target.relayOrigin);
  const on = useFeature(target?.environmentId, scope?.workspaceId ?? null, "orchestrators");
  if (target === null || !on) return null;
  if (ref === null || (shell !== null && isInactiveDesignation(shell)))
    return scope ? () => openSetupFor(scope) : null;
  return () => {
    showOrchestratorWork(ref, { relayOrigin: target.relayOrigin });
    void navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: ref.environmentId, threadId: ref.threadId },
    });
  };
}
