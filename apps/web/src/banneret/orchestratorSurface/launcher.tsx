// Banneret Hub: the "Orchestrator" entry of the right panel's "Open a surface" menu. It is offered only
// in an orchestrator thread (main or project, company or Personal); an ordinary thread never shows it.
import { use } from "react";

import { FileMetadataThreadContext } from "~/hooks/FileMetadataThreadProvider";
import { OrchestratorIcon } from "./OrchestratorIcon";
import { useOrchestratorRole } from "./role";
import { openOrchestratorSurface } from "./surface";

export function useOrchestratorSurfaceActions() {
  const threadRef = use(FileMetadataThreadContext);
  const role = useOrchestratorRole(threadRef);
  return role && threadRef
    ? [
        {
          label: "Orchestrator",
          icon: ({ className }: { className?: string }) => (
            <OrchestratorIcon
              className={className}
              {...(role.role === "project" ? { project: { id: role.projectId } } : {})}
            />
          ),
          shortcut: "R",
          available: true,
          disabledReason: "",
          onClick: () =>
            openOrchestratorSurface(threadRef, {
              relayOrigin: role.relayOrigin,
              projectId: role.projectId,
            }),
        },
      ]
    : [];
}
