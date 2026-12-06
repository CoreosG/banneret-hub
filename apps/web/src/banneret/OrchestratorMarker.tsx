import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { useEffect } from "react";
import { useQuietThreadShell } from "../state/entities";
import { selectOrchestrator, useOrchestrators } from "./orchestratorStore";
import { useFeature } from "./featuresStore";
import { relayKey, useEnrolmentView } from "./enrolmentStore";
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
  const prefix = relayKey({ environmentId: thread.environmentId, relayOrigin: "" });
  const key = useOrchestrators(
    (state) =>
      Object.entries(state.byRelay).find(
        ([key, state]) =>
          key.startsWith(prefix) && Object.values(state.projects).includes(thread.threadId),
      )?.[0],
  );
  const origin = key?.slice(prefix.length);
  const scope = useEnrolmentView(thread.environmentId, origin || null);
  const enabled = useFeature(thread.environmentId, scope?.workspaceId ?? null, "orchestrators");
  const shell = useQuietThreadShell(key && enabled ? thread : null);
  const inactive = useRefreshInactiveDesignation(
    shell,
    thread.environmentId,
    enabled ? origin : undefined,
  );
  const projectId = useOrchestrators((state) =>
    key
      ? (Object.entries(state.byRelay[key]?.projects ?? {}).find(
          ([, id]) => id === thread.threadId,
        )?.[0] ?? null)
      : null,
  );
  return key && enabled && !inactive ? (
    <small className="ml-1 inline-flex items-center gap-1 text-muted-foreground">
      <OrchestratorIcon project={{ id: projectId }} />
      Project orchestrator
    </small>
  ) : null;
}
