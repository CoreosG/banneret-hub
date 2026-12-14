import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { useEffect } from "react";
import { Tooltip, TooltipTrigger, TooltipPopup } from "../components/ui/tooltip";
import { useQuietThreadShell } from "../state/entities";
import { selectOrchestrator, useOrchestrators } from "./orchestratorStore";
import { useFeature } from "./featuresStore";
import { useEnrolmentView } from "./enrolmentStore";
import { parseRoleKey, roleKeyOf } from "./orchestratorSurface/role";
import { OrchestratorIcon } from "./orchestratorSurface/OrchestratorIcon";

export const isInactiveDesignation = (shell: ReturnType<typeof useQuietThreadShell>) =>
  Boolean(
    shell?.archivedAt ||
    shell?.deletedAt ||
    shell?.settledAt ||
    shell?.settledOverride === "settled",
  );

function useRefreshInactiveDesignation(
  shell: ReturnType<typeof useQuietThreadShell>,
  environmentId: EnvironmentId | undefined,
  relayOrigin: string | undefined,
) {
  const inactive = isInactiveDesignation(shell);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a settlement or archive invalidates the designation cached by this window
  useEffect(() => {
    if (inactive && environmentId && relayOrigin !== undefined)
      void selectOrchestrator({ environmentId, relayOrigin }, { action: "get", relayOrigin });
  }, [inactive, environmentId, relayOrigin]);
  return inactive;
}

export function OrchestratorMarker({ thread }: { thread: ScopedThreadRef }) {
  const key = useOrchestrators((state) => roleKeyOf(state.byRelay, thread));
  const role = parseRoleKey(thread.environmentId, key);
  const origin = role?.relayOrigin;
  const scope = useEnrolmentView(thread.environmentId, origin || null);
  const enabled = useFeature(thread.environmentId, scope?.workspaceId ?? null, "orchestrators");
  const shell = useQuietThreadShell(key && enabled ? thread : null);
  const inactive = useRefreshInactiveDesignation(
    shell,
    thread.environmentId,
    enabled ? origin : undefined,
  );
  if (!role || !enabled || inactive) return null;
  const label = role.role === "main" ? "Main orchestrator" : "Project orchestrator";
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            role="img"
            aria-label={label}
            className="mr-1 inline-flex align-middle text-muted-foreground"
          />
        }
      >
        <OrchestratorIcon project={role.role === "project" ? { id: role.projectId } : undefined} />
      </TooltipTrigger>
      <TooltipPopup>{label}</TooltipPopup>
    </Tooltip>
  );
}
