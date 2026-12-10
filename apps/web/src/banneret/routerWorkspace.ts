// Banneret Hub: the workspace a window's router is bound to, for code that holds the router and is
// outside React, such as New thread and its shortcuts. The main window's router has none.
import type { AnyRouter } from "@tanstack/react-router";

import type { WorkspaceBinding } from "./workspaces.logic";

export function routerWorkspaceBinding(router: AnyRouter): WorkspaceBinding {
  const context = router.options?.context as
    | { readonly banneretWorkspace?: WorkspaceBinding }
    | undefined;
  return context?.banneretWorkspace;
}
