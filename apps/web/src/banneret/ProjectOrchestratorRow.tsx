// Banneret Hub: a project's orchestrator is one row under its project header, set apart like the main
// orchestrator's row, and the project's thread list never lists that thread: the row is where it lives. A
// closed folder draws no row, and lists no thread either.
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import type { CSSProperties } from "react";

import { SidebarMenuButton, SidebarMenuItem, useSidebar } from "../components/ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../components/ui/tooltip";
import type { SidebarProjectSnapshot } from "../sidebarProjectGrouping";
import { useQuietThreadShell } from "../state/entities";
import { cn } from "../lib/utils";
import { useEnrolmentView } from "./enrolmentStore";
import { useFeature } from "./featuresStore";
import { orchestratorStatus, OrchestratorRowMenu } from "./MainOrchestratorRow";
import { isInactiveDesignation } from "./OrchestratorMarker";
import { useOrchestrators } from "./orchestratorStore";
import { designationOf, SEPARATOR } from "./projectOrchestrators";
import { OrchestratorIcon } from "./orchestratorSurface/OrchestratorIcon";
import { useShowsOrchestrator } from "./sidebarOrchestrators";

export function ProjectOrchestratorRow({
  group,
  collapsed = false,
}: {
  readonly group: SidebarProjectSnapshot;
  /** The folder is closed: the thread stays out of the list, and the row waits for it to open. */
  readonly collapsed?: boolean;
}) {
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
  if (!shown || collapsed) return null;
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
      <OrchestratorIcon project={{ id: group.memberProjects[0]?.id ?? null }} />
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
      <OrchestratorRowMenu
        environmentId={environmentId}
        threadId={threadId}
        className="rounded-md bg-primary/6"
      >
        {shell.title ? (
          <Tooltip>
            <TooltipTrigger render={button} />
            <TooltipPopup side="right">{shell.title}</TooltipPopup>
          </Tooltip>
        ) : (
          button
        )}
      </OrchestratorRowMenu>
    </SidebarMenuItem>
  );
}
