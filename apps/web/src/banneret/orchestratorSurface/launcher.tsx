// Banneret Hub: the "Orchestrator" entry of the right panel's "Open a surface" menu. It is offered only
// in an orchestrator thread (main or project, company or Personal); an ordinary thread never shows it.
import { use } from "react";

import { FileMetadataThreadContext } from "~/hooks/FileMetadataThreadProvider";
import { MessagesSquareIcon } from "lucide-react";

import { useCompanyChat } from "./CompanyChat";
import { OrchestratorIcon } from "./OrchestratorIcon";
import { useOrchestratorRole } from "./role";
import { openCompanyChatSurface, openOrchestratorSurface } from "./surface";

export function useOrchestratorSurfaceActions() {
  const threadRef = use(FileMetadataThreadContext);
  const role = useOrchestratorRole(threadRef);
  // Company chat has its own entry, in company orchestrator threads where the relay offers chat.
  const chat = useCompanyChat(role, threadRef) !== null;
  if (!role || !threadRef) return [];
  return [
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
    ...(chat
      ? [
          {
            label: "Company chat",
            icon: ({ className }: { className?: string }) => (
              <MessagesSquareIcon className={className} />
            ),
            shortcut: "C",
            available: true,
            disabledReason: "",
            onClick: () => openCompanyChatSurface(threadRef),
          },
        ]
      : []),
  ];
}
