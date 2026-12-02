// Banneret Hub: the sidebar row that opens a person's main orchestrator, in a company workspace and in
// Personal. With none set it opens the setup card instead of making a thread; after "Not now" or
// "I don't want one" it reads "Set up orchestrator" in a quiet style.
import { useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { CirclePlusIcon, UsersIcon } from "lucide-react";

import { SidebarMenuButton, SidebarMenuItem, useSidebar } from "../components/ui/sidebar";
import { useQuietThreadShell } from "../state/entities";
import { relayKey, type RelayTarget } from "./enrolmentStore";
import { isInactiveDesignation } from "./OrchestratorMarker";
import { openSetupFor } from "./OrchestratorSetup";
import { selectOrchestrator, useOrchestrators } from "./orchestratorStore";
import { scopeOf } from "./threadMenu";

export function MainOrchestratorRow({ target }: { readonly target: RelayTarget }) {
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebar();
  const { environmentId, relayOrigin } = target;
  const designations = useOrchestrators((state) => state.byRelay[relayKey(target)]);
  const main = designations?.main ?? null;
  const pinned = useQuietThreadShell(main ? { environmentId, threadId: main } : null);
  const hasDesignations = designations !== undefined;
  const shellUnavailable = !pinned || isInactiveDesignation(pinned);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- sync the persisted slot on mount or after its cached thread becomes unavailable
  useEffect(() => {
    if (!hasDesignations || (main !== null && shellUnavailable))
      void selectOrchestrator({ environmentId, relayOrigin }, { relayOrigin, action: "get" });
  }, [environmentId, relayOrigin, hasDesignations, main, shellUnavailable]);

  const setUp = main === null && designations?.choice !== undefined;
  const Icon = setUp ? CirclePlusIcon : UsersIcon;
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        onClick={async () => {
          const current = await selectOrchestrator(target, { relayOrigin, action: "get" });
          if (!current) return;
          if (current.main) {
            if (isMobile) setOpenMobile(false);
            await navigate({
              to: "/$environmentId/$threadId",
              params: { environmentId, threadId: current.main },
            });
            return;
          }
          const scope = scopeOf(environmentId, relayOrigin);
          if (scope) openSetupFor(scope);
        }}
      >
        <Icon className={setUp ? "text-muted-foreground" : undefined} />
        <span className={setUp ? "text-muted-foreground" : undefined}>
          {setUp ? "Set up orchestrator" : pinned?.title || "Main orchestrator"}
        </span>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}
