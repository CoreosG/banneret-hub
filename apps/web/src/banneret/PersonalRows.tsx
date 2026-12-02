// Banneret Hub: Personal's one sidebar row, the main orchestrator, above its projects. A company
// workspace has the row among its own (EnterpriseSidebarRows.tsx); a named Solo workspace holds no
// orchestrators and gets none.
import { SidebarGroup, SidebarMenu } from "../components/ui/sidebar";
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
  if (environmentId === null || !personal || !enabled) return null;
  return (
    <SidebarGroup>
      <SidebarMenu aria-label="Personal">
        <MainOrchestratorRow target={{ environmentId, relayOrigin: PERSONAL_ORIGIN }} />
      </SidebarMenu>
    </SidebarGroup>
  );
}
