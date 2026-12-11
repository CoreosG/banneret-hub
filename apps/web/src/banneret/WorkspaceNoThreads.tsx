// Banneret Hub: the sidebar's empty line names the active workspace, so an empty workspace does not
// read like an empty app. Upstream lists a project only once it has threads.
import type { ReactNode } from "react";

import { useWorkspaceAwaitingConfirmation } from "./useWorkspaceAwaitingConfirmation";
import { effectiveWorkspaceId } from "./workspaces.logic";
import { useWorkspaces } from "./workspacesStore";
import { useScopedWorkspaceChoice } from "./workspaceScope";

export function WorkspaceNoThreads(props: {
  /** Upstream's line, kept for Personal. */
  readonly fallback: ReactNode;
}) {
  const workspaces = useWorkspaces();
  const activeId = effectiveWorkspaceId(useScopedWorkspaceChoice(), workspaces);
  const active = workspaces.find((workspace) => workspace.id === activeId);
  const awaiting = useWorkspaceAwaitingConfirmation();
  if (awaiting) return <>Confirm this device to open {awaiting.workspace}</>;
  return active === undefined ? props.fallback : <>No threads in {active.name} yet</>;
}
