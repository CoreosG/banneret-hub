// Banneret Hub: marks a project row whose owning workspace is unclear, which refuses a launch there.
// "Move to workspace" in the row's menu settles it.
import type { SidebarProjectSnapshot } from "../sidebarProjectGrouping";
import { projectOwnership } from "./workspaces.logic";
import { useWorkspaces } from "./workspacesStore";

export function OwnershipUnclearMark({ group }: { readonly group: SidebarProjectSnapshot }) {
  const workspaces = useWorkspaces();
  const unclear =
    !group.isScratch &&
    group.memberProjects.some((project) => projectOwnership(project, workspaces) === null);
  return unclear ? (
    <span className="shrink-0 text-muted-foreground text-xs">Ownership unclear</span>
  ) : null;
}
