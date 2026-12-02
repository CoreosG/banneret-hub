// Banneret Hub: the sidebar row that opens a person's main orchestrator, in a company workspace and in
// Personal. With none set it opens the setup card instead of making a thread; after "Not now" or
// "I don't want one" it reads "Set up orchestrator" in a quiet style.
import { useNavigate } from "@tanstack/react-router";
import { CirclePlusIcon, UsersIcon } from "lucide-react";

import { SidebarMenuButton, SidebarMenuItem, useSidebar } from "../components/ui/sidebar";
import { useQuietThreadShell } from "../state/entities";
import { relayKey, type RelayTarget } from "./enrolmentStore";
import { useRefreshInactiveDesignation } from "./OrchestratorMarker";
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
  const inactive = useRefreshInactiveDesignation(pinned, environmentId, relayOrigin);
  const title = !inactive && pinned?.title;
  const answered = !title && designations?.choice !== undefined;
  const Icon = answered ? CirclePlusIcon : UsersIcon;
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        onClick={async () => {
          const current = await selectOrchestrator(target, { relayOrigin, action: "get" });
          if (current?.main) {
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
        <Icon className={answered ? "text-muted-foreground" : undefined} />
        <span className={answered ? "text-muted-foreground" : undefined}>
          {title || (answered ? "Set up orchestrator" : "Main orchestrator")}
        </span>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}
