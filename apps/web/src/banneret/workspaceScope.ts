// Banneret Hub: which workspace a part of the app works in. The main window follows the active one.
// A popped-out thread keeps its own, so nothing it draws reads the main window's choice.
import { createContext, useContext } from "react";

import type { ActiveWorkspaceId, WorkspaceBinding } from "./workspaces.logic";
import { useWorkspacesStore } from "./workspacesStore";

/** Undefined, the default, follows the active workspace. */
export const BoundWorkspaceContext = createContext<WorkspaceBinding>(undefined);

/** This part's binding, to hand down to code that runs outside React. */
export function useWorkspaceBinding(): WorkspaceBinding {
  return useContext(BoundWorkspaceContext);
}

/** {@link useScopedWorkspaceChoice} outside React, as the store stands now. */
export function readScopedWorkspaceChoice(binding: WorkspaceBinding): ActiveWorkspaceId {
  return binding === undefined ? useWorkspacesStore.getState().activeId : binding;
}

/**
 * The bound or active workspace id, as stored: settle it with `effectiveWorkspaceId` before use.
 * Every hook that scopes company data reads this, never the store's `activeId`.
 */
export function useScopedWorkspaceChoice(): ActiveWorkspaceId {
  const bound = useWorkspaceBinding();
  const active = useWorkspacesStore((state) => state.activeId);
  return bound === undefined ? active : bound;
}
