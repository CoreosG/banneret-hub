// Banneret Hub: draws each workspace window: its own router, bound to its workspace, in a document
// of its own that is named after the workspace.
import { DEFAULT_WORKSPACE_LABEL } from "@t3tools/contracts";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

import { PortalContainerContext } from "../components/ui/portal-container";
import { OwnerWindowContext } from "../lib/ownerWindow";
import { getRouter } from "../router";
import { useWorkspaces } from "./workspacesStore";
import { BoundWorkspaceContext } from "./workspaceScope";
import {
  closeWorkspaceWindow,
  useWorkspaceWindows,
  type WorkspaceWindow,
} from "./workspaceWindowStore";

function WorkspaceWindowPortal({ entry }: { readonly entry: WorkspaceWindow }) {
  const { workspaceId } = entry;
  const workspace = useWorkspaces().find(({ id }) => id === workspaceId);
  // The person left or deleted it. Its projects fall back to Default, which must not bring the
  // window along.
  const gone = workspaceId !== null && workspace === undefined;
  const [router] = useState(() =>
    getRouter(createMemoryHistory({ initialEntries: ["/"] }), { banneretWorkspace: workspaceId }),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes the native window once its workspace is no longer the person's
  useEffect(() => {
    if (gone) closeWorkspaceWindow(workspaceId);
  }, [gone, workspaceId]);

  if (gone) return null;
  return createPortal(
    <BoundWorkspaceContext value={workspaceId}>
      <OwnerWindowContext value={entry.window}>
        <PortalContainerContext value={entry.popups}>
          {/* React moves a title to the head of the document it is drawn in. */}
          <title>{workspace?.name ?? DEFAULT_WORKSPACE_LABEL}</title>
          <RouterProvider router={router} />
        </PortalContainerContext>
      </OwnerWindowContext>
    </BoundWorkspaceContext>,
    entry.app,
  );
}

export function WorkspaceWindowsHost() {
  const windows = useWorkspaceWindows((state) => state.windows);
  return windows.map((entry) => <WorkspaceWindowPortal key={entry.name} entry={entry} />);
}
