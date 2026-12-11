// Banneret Hub: marks a project row whose owning workspace is unclear, which refuses a launch there.
// "Move to workspace" in the row's menu settles it.
import type { SidebarProjectSnapshot } from "../sidebarProjectGrouping";
import { isOwnershipUnclear } from "./workspaces.logic";
import { useWorkspaces } from "./workspacesStore";

export function OwnershipUnclearMark({ group }: { readonly group: SidebarProjectSnapshot }) {
  const workspaces = useWorkspaces();
  return isOwnershipUnclear(group, workspaces) ? (
    <span className="shrink-0 text-muted-foreground text-xs">Ownership unclear</span>
  ) : null;
}
