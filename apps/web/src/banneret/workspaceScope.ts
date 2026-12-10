// Banneret Hub: which workspace a part of the app works in. The main window follows the active one.
// A popped-out thread keeps its own, so nothing it draws reads the main window's choice.
import { createContext, useContext } from "react";

import type { ActiveWorkspaceId } from "./workspaces.logic";
import { useWorkspacesStore } from "./workspacesStore";

/** Undefined, the default, follows the active workspace. */
export const BoundWorkspaceContext = createContext<ActiveWorkspaceId | undefined>(undefined);

/**
 * The bound or active workspace id, as stored: settle it with `effectiveWorkspaceId` before use.
 * Every hook that scopes company data reads this, never the store's `activeId`.
 */
export function useScopedWorkspaceChoice(): ActiveWorkspaceId {
  const bound = useContext(BoundWorkspaceContext);
  const active = useWorkspacesStore((state) => state.activeId);
  return bound === undefined ? active : bound;
}
