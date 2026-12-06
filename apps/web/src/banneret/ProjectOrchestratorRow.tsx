// Banneret Hub: a project's orchestrator is one row under its project header, set apart like the main
// orchestrator's row, and the project's thread list leaves that thread out while the row shows it.
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { WorkflowIcon } from "lucide-react";
import type { CSSProperties } from "react";

import { SidebarMenuButton, SidebarMenuItem, useSidebar } from "../components/ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../components/ui/tooltip";
import type { SidebarProjectSnapshot } from "../sidebarProjectGrouping";
import { useQuietThreadShell } from "../state/entities";
import { cn } from "../lib/utils";
import { relayKey, useEnrolmentView } from "./enrolmentStore";
import { useFeature } from "./featuresStore";
import { orchestratorStatus } from "./MainOrchestratorRow";
import { isInactiveDesignation } from "./OrchestratorMarker";
import { useOrchestrators } from "./orchestratorStore";
import { useShowsOrchestrator } from "./sidebarOrchestrators";

const SEPARATOR = "\u0001";

/** The relay key and thread of the first member project that has an orchestrator, as one string. */
function designationOf(
  byRelay: ReturnType<typeof useOrchestrators.getState>["byRelay"],
  group: SidebarProjectSnapshot,
) {
  for (const member of group.memberProjects) {
    const prefix = relayKey({ environmentId: member.environmentId, relayOrigin: "" });
    for (const [key, designations] of Object.entries(byRelay)) {
      const threadId = key.startsWith(prefix) ? designations.projects[member.id] : undefined;
      if (threadId)
        return [member.environmentId, key.slice(prefix.length), threadId].join(SEPARATOR);
    }
  }
  return null;
}

export function ProjectOrchestratorRow({ group }: { readonly group: SidebarProjectSnapshot }) {
  const found = useOrchestrators((state) => designationOf(state.byRelay, group));
  const [machine, origin, thread] = found?.split(SEPARATOR) ?? [];
  const environmentId = machine ? EnvironmentId.make(machine) : null;
  const scope = useEnrolmentView(environmentId, origin);
  const enabled = useFeature(environmentId, scope?.workspaceId ?? null, "orchestrators");
  const threadId = thread && enabled ? ThreadId.make(thread) : null;
  const shell = useQuietThreadShell(environmentId && threadId ? { environmentId, threadId } : null);
  const shown = environmentId && threadId && shell && !isInactiveDesignation(shell);
  useShowsOrchestrator(environmentId ?? group.environmentId, shown ? threadId : null);
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebar();
  if (!shown) return null;
  const status = orchestratorStatus(shell);
  const button = (
    <SidebarMenuButton
      style={{ "--sidebar-icon-color": "var(--primary)" } as CSSProperties}
      onClick={() => {
        if (isMobile) setOpenMobile(false);
        void navigate({
          to: "/$environmentId/$threadId",
          params: { environmentId: environmentId, threadId },
        });
      }}
    >
      <WorkflowIcon />
      <span className="min-w-0 flex-1 truncate font-medium text-foreground">Orchestrator</span>
      <span
        data-testid="orchestrator-status"
        className="inline-flex shrink-0 items-center gap-1.5 font-normal text-muted-foreground text-xs"
      >
        <span aria-hidden className={cn("size-1.5 rounded-full", status.dotClass)} />
        {status.label}
      </span>
    </SidebarMenuButton>
  );
  return (
    <SidebarMenuItem data-banneret-project-orchestrator-row>
      <div className="rounded-md bg-primary/6">
        {shell.title ? (
          <Tooltip>
            <TooltipTrigger render={button} />
            <TooltipPopup side="right">{shell.title}</TooltipPopup>
          </Tooltip>
        ) : (
          button
        )}
      </div>
    </SidebarMenuItem>
  );
}
