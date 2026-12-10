// Banneret Hub: what the sidebar does differently in a workspace window, where a second copy of it
// runs beside the main window's.
import { useRouter } from "@tanstack/react-router";
import { useState } from "react";

import { useUiStateStore } from "../uiStateStore";
import { routerWorkspaceBinding } from "./routerWorkspace";

export function useInWorkspaceWindow() {
  return routerWorkspaceBinding(useRouter()) !== undefined;
}

/**
 * The sidebar's project filter. A workspace window keeps its own, so filtering it never filters the
 * main window.
 */
export function useSidebarProjectScope() {
  const inWorkspaceWindow = useInWorkspaceWindow();
  const shared = useUiStateStore((store) => store.sidebarProjectScopeKeys);
  const setShared = useUiStateStore((store) => store.setSidebarProjectScopeKeys);
  const [own, setOwn] = useState<readonly string[]>([]);
  return inWorkspaceWindow ? ([own, setOwn] as const) : ([shared, setShared] as const);
}
