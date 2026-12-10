// Banneret Hub: the Default workspace's orchestrator and Pool entries sit above its projects.
import { DEFAULT_WORKSPACE_LABEL } from "@t3tools/contracts";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { ServerIcon } from "lucide-react";
import {
  SidebarGroup,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "../components/ui/sidebar";
import { usePrimaryEnvironmentId } from "../state/environments";
import { useFeature } from "./featuresStore";
import { MainOrchestratorRow } from "./MainOrchestratorRow";
import { PERSONAL_ORIGIN } from "./orchestratorStore";
import { effectiveWorkspaceId } from "./workspaces.logic";
import { useWorkspaces, useWorkspacesStore } from "./workspacesStore";

export function PersonalRows() {
  const environmentId = usePrimaryEnvironmentId();
  const workspaces = useWorkspaces();
  const personal =
    effectiveWorkspaceId(
      useWorkspacesStore((state) => state.activeId),
      workspaces,
    ) === null;
  const enabled = useFeature(environmentId, null, "orchestrators");
  const pathname = useLocation({ select: (location) => location.pathname });
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebar();
  if (environmentId === null || !personal) return null;
  return (
    <SidebarGroup>
      <SidebarMenu aria-label={DEFAULT_WORKSPACE_LABEL}>
        {enabled && (
          <MainOrchestratorRow target={{ environmentId, relayOrigin: PERSONAL_ORIGIN }} />
        )}
        <SidebarMenuItem>
          <SidebarMenuButton
            isActive={pathname === "/pool"}
            onClick={() => {
              if (isMobile) setOpenMobile(false);
              void navigate({ to: "/pool" });
            }}
          >
            <ServerIcon />
            <span>Pool</span>
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
    </SidebarGroup>
  );
}
