// Banneret Hub: marks a project row whose owning workspace is unclear, which refuses a launch there.
// "Move to workspace" in the row's menu settles it.
import { Tooltip, TooltipTrigger, TooltipPopup } from "../components/ui/tooltip";
import type { SidebarProjectSnapshot } from "../sidebarProjectGrouping";
import { ownershipIssue, projectOwnership } from "./workspaces.logic";
import { useWorkspaces } from "./workspacesStore";

export function OwnershipUnclearMark({ group }: { readonly group: SidebarProjectSnapshot }) {
  const workspaces = useWorkspaces();
  const issue = ownershipIssue(group, workspaces);
  if (!issue) return null;
  const reason =
    issue === "folder"
      ? "The company workspace lists this repository. To assign a folder, right-click the project and choose Move to workspace."
      : "Multiple workspaces claim this project. Review its assignments in Move to workspace before starting a thread.";
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="shrink-0 text-muted-foreground text-xs" />}>
        {issue === "folder" ? "Unassigned" : "Workspace conflict"}
      </TooltipTrigger>
      <TooltipPopup className="max-w-72 wrap-anywhere">
        {reason}
        {group.memberProjects
          .filter((project) => projectOwnership(project, workspaces) === null)
          .map((project) => (
            <span
              key={JSON.stringify([project.environmentId, project.workspaceRoot])}
              className="mt-1 block font-mono"
            >
              {project.environmentLabel ? project.environmentLabel + " · " : ""}
              {project.workspaceRoot}
            </span>
          ))}
      </TooltipPopup>
    </Tooltip>
  );
}
