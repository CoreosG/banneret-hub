import { createRouter, RouterHistory } from "@tanstack/react-router";

import type { WorkspaceBinding } from "./banneret/workspaces.logic";
import { observeNavigationBlockers } from "./lib/navigationBlockers";
import { routeTree } from "./routeTree.gen";

export function getRouter(
  history: RouterHistory,
  // Banneret Hub: a workspace window's router names the one workspace it shows.
  context: { readonly banneretWorkspace?: WorkspaceBinding } = {},
) {
  return createRouter({
    routeTree,
    history: observeNavigationBlockers(history),
    context,
    defaultPreload: "intent",
  });
}

export type AppRouter = ReturnType<typeof getRouter>;

declare module "@tanstack/react-router" {
  interface Register {
    router: AppRouter;
  }
}
