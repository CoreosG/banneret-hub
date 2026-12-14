// Banneret Hub: marks a project row whose owning workspace is unclear, which refuses a launch there.
// "Move to workspace" in the row's menu settles it.
import { useRef } from "react";
import type { ContextMenuSource } from "@t3tools/contracts";
import { contextMenuSourceOf } from "../contextMenuSource";
import {
  Popover,
  PopoverTrigger,
  PopoverPopup,
  PopoverTitle,
  PopoverClose,
} from "../components/ui/popover";
import { Button } from "../components/ui/button";
import { Tooltip, TooltipTrigger, TooltipPopup } from "../components/ui/tooltip";
import type { SidebarProjectSnapshot } from "../sidebarProjectGrouping";
import { ownershipIssue, projectOwnership } from "./workspaces.logic";
import { useWorkspaces } from "./workspacesStore";

export function OwnershipUnclearMark({
  group,
  onReview,
}: {
  readonly group: SidebarProjectSnapshot;
  readonly onReview?: (position: { x: number; y: number }, source: ContextMenuSource) => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const workspaces = useWorkspaces();
  const issue = ownershipIssue(group, workspaces);
  if (!issue) return null;
  const label = issue === "folder" ? "Unassigned" : "Workspace conflict";
  const paths = group.memberProjects
    .filter((project) => projectOwnership(project, workspaces) === null)
    .map((project) => (
      <span
        key={JSON.stringify([project.environmentId, project.workspaceRoot])}
        className="mt-1 block font-mono"
      >
        {project.environmentLabel ? project.environmentLabel + " · " : ""}
        {project.workspaceRoot}
      </span>
    ));
  if (onReview)
    return (
      <Popover>
        <PopoverTrigger
          render={<Button ref={trigger} size="xs" variant="link" />}
          aria-label={label + " · " + group.displayName}
        >
          <span className="underline decoration-dotted underline-offset-4">{label}</span>
        </PopoverTrigger>
        <PopoverPopup padding="compact" width="sm" className="wrap-anywhere">
          <PopoverTitle>{group.displayName}</PopoverTitle>
          <p className="mt-2">
            {issue === "folder"
              ? "Company repository with unassigned folders"
              : "More than one workspace claims the same folder."}
          </p>
          <div className="text-muted-foreground text-xs">{paths}</div>
          <p className="my-3">
            Choose <strong>Move to workspace</strong> to review assignments.
          </p>
          <PopoverClose
            render={<Button size="sm" variant="outline" />}
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              // The context menu restores focus to its opener. The popover button unmounts.
              trigger.current?.focus({ preventScroll: true });
              onReview({ x: rect.left, y: rect.bottom }, contextMenuSourceOf(event));
            }}
          >
            Open project menu
          </PopoverClose>
        </PopoverPopup>
      </Popover>
    );
  const reason =
    issue === "folder"
      ? "The company workspace lists this repository. To assign a folder, right-click the project and choose Move to workspace."
      : "Multiple workspaces claim this project. Review its assignments in Move to workspace before starting a thread.";
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="shrink-0 text-muted-foreground text-xs" />}>
        {label}
      </TooltipTrigger>
      <TooltipPopup className="max-w-72 wrap-anywhere">
        {reason}
        {paths}
      </TooltipPopup>
    </Tooltip>
  );
}
