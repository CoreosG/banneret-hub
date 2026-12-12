// Banneret Hub: the sidebar row for a main orchestrator on another of the person's machines, as a company's
// relay names it or, in Default, as a linked machine says: "Main orchestrator · on <machine>", with
// "· offline" when that machine has not been heard from. Nothing replaces it on its own: "Set up here
// instead" opens the usual setup card.
import type { OrchestratorElsewhere } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { WorkflowIcon } from "lucide-react";
import { useEffect } from "react";

import { Button } from "../components/ui/button";
import { SidebarMenuButton, SidebarMenuItem, useSidebar } from "../components/ui/sidebar";
import { useConnectedEnvironmentIds } from "../state/environments";
import type { RelayTarget } from "./enrolmentStore";
import { openSetupFor } from "./OrchestratorSetup";
import { selectOrchestrator } from "./orchestratorStore";
import { showOrchestratorWork } from "./orchestratorSurface/surface";
import { scopeOf } from "./threadMenu";

function elsewhereLabel(away: Pick<OrchestratorElsewhere, "machine" | "online">) {
  return `Main orchestrator · on ${away.machine}${away.online ? "" : " · offline"}`;
}

export function MainOrchestratorElsewhere(props: {
  readonly target: RelayTarget;
  readonly away: OrchestratorElsewhere;
}) {
  const { target, away } = props;
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebar();
  const reachable = useConnectedEnvironmentIds().includes(away.environmentId);
  const label = elsewhereLabel(away);
  const { environmentId, relayOrigin } = target;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- what another machine says changes with no event here
  useEffect(() => {
    const refresh = setInterval(
      () => void selectOrchestrator({ environmentId, relayOrigin }, { relayOrigin, action: "get" }),
      60_000,
    );
    return () => clearInterval(refresh);
  }, [environmentId, relayOrigin]);
  return (
    <SidebarMenuItem data-banneret-orchestrator-row className="mb-1">
      <div className="border-sidebar-border border-b pb-1">
        <SidebarMenuButton
          data-testid="orchestrator-elsewhere"
          aria-disabled={!reachable}
          onClick={() => {
            if (!reachable) return;
            if (isMobile) setOpenMobile(false);
            showOrchestratorWork(
              { environmentId: away.environmentId, threadId: away.threadId },
              { relayOrigin },
            );
            void navigate({
              to: "/$environmentId/$threadId",
              params: { environmentId: away.environmentId, threadId: away.threadId },
            });
          }}
        >
          <WorkflowIcon className="text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate text-muted-foreground">{label}</span>
        </SidebarMenuButton>
        <Button
          size="xs"
          type="button"
          variant="ghost"
          className="mt-0.5 ml-2"
          onClick={() => {
            const scope = scopeOf(target.environmentId, target.relayOrigin);
            if (scope) openSetupFor(scope);
          }}
        >
          Set up here instead
        </Button>
      </div>
    </SidebarMenuItem>
  );
}
