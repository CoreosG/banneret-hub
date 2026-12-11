// Banneret Hub: which project folders the sidebar draws. A project or No project heading with no
// active thread is hidden until the header's eye is on, a choice kept per workspace on this device.
// Only the folder hides: search, the project picker and its menus still list the project.
import type { BanneretWorkspace } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { EyeIcon, EyeOffIcon } from "lucide-react";

import { SidebarHeaderIconButton } from "../components/sidebar/SidebarThreadHeader";
import { useLocalStorage } from "../hooks/useLocalStorage";
import type { SidebarProjectSnapshot } from "../sidebarProjectGrouping";
import { hasActiveOrchestrator, keepEmptyFolder } from "./projectOrchestrators";
import {
  effectiveWorkspaceId,
  isOwnershipUnclear,
  type ActiveWorkspaceId,
} from "./workspaces.logic";
import { useScopedWorkspaceChoice } from "./workspaceScope";
import { useWorkspaces } from "./workspacesStore";

export function quietProjectsKey(
  activeId: ActiveWorkspaceId,
  workspaces: ReadonlyArray<BanneretWorkspace>,
) {
  return `banneret:sidebar-quiet-projects:${effectiveWorkspaceId(activeId, workspaces) ?? "default"}`;
}

function useShowQuietProjects() {
  const workspaces = useWorkspaces();
  const key = quietProjectsKey(useScopedWorkspaceChoice(), workspaces);
  return useLocalStorage(key, false, Schema.Boolean);
}

/** Whether the sidebar draws a folder that has no thread to list in it. */
export function keepSidebarFolder(
  group: SidebarProjectSnapshot,
  view: {
    /** The sidebar is filtered to chosen projects. */
    readonly scoped: boolean;
    readonly showQuiet: boolean;
    /** Threads that are not settled but are listed outside the folders: pinned and snoozed. */
    readonly elsewhere: ReadonlyArray<{
      readonly environmentId: string;
      readonly projectId: string;
    }>;
    readonly workspaces: ReadonlyArray<BanneretWorkspace>;
  },
) {
  // No project has nothing but its threads to show: only the eye keeps an empty heading.
  if (group.isScratch) return view.showQuiet;
  // An archived project is out of the sidebar, eye on or off.
  if (!keepEmptyFolder(group)) return false;
  return (
    view.scoped ||
    view.showQuiet ||
    isOwnershipUnclear(group, view.workspaces) ||
    hasActiveOrchestrator(group) ||
    view.elsewhere.some((thread) =>
      group.memberProjectRefs.some(
        (ref) => ref.environmentId === thread.environmentId && ref.projectId === thread.projectId,
      ),
    )
  );
}

export function useKeepSidebarFolder() {
  const [showQuiet] = useShowQuietProjects();
  const workspaces = useWorkspaces();
  return (
    group: SidebarProjectSnapshot,
    scoped: boolean,
    elsewhere: Parameters<typeof keepSidebarFolder>[1]["elsewhere"],
  ) => keepSidebarFolder(group, { scoped, showQuiet, elsewhere, workspaces });
}

export function QuietProjectsButton() {
  const [shown, setShown] = useShowQuietProjects();
  return (
    <SidebarHeaderIconButton
      label="Show projects with no active threads"
      aria-pressed={shown}
      onClick={() => setShown(!shown)}
    >
      {shown ? <EyeIcon /> : <EyeOffIcon />}
    </SidebarHeaderIconButton>
  );
}
