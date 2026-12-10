// Banneret Hub: binds a popped-out thread to the workspace it was opened from, names the window after
// it, and closes the window when the thread route guard would refuse the thread.
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useEffect, useState, type ReactNode } from "react";

import { popoutWorkspaceVerdict } from "./popoutWorkspace.logic";
import { useScratchOwners } from "./scratchOwnership";
import { useThreadTargetProject } from "./useRouteProject";
import { isWorkspaceScratch, type ActiveWorkspaceId } from "./workspaces.logic";
import { useRouteWorkspaceId } from "./WorkspacesHost";
import { BoundWorkspaceContext } from "./workspaceScope";

export function PopoutWorkspace({
  threadRef,
  title = "",
  onRefused,
  children,
}: {
  threadRef: ScopedThreadRef;
  title: string | undefined;
  onRefused: () => void;
  children: ReactNode;
}) {
  const routed = useThreadTargetProject({ kind: "server", threadRef });
  const { loaded, workspaces, targetId } = useRouteWorkspaceId(routed);
  // A No project thread's workspace is known from its machine's ownership map or its own hint.
  const ownerKnown = useScratchOwners(
    ({ byEnvironment, unreadable }) =>
      Object.hasOwn(byEnvironment, threadRef.environmentId) ||
      Object.hasOwn(unreadable, threadRef.environmentId),
  );
  const project = routed?.project;
  const [bound, setBound] = useState<ActiveWorkspaceId | undefined>(undefined);
  const verdict = popoutWorkspaceVerdict({
    bound,
    workspaces,
    loaded:
      loaded &&
      (workspaces.length === 0 ||
        (!!project &&
          (!isWorkspaceScratch(project) || ownerKnown || !!routed?.source?.scratchWorkspaceId))),
    threadWorkspaceId: targetId,
  });
  if (bound === undefined && verdict.kind === "show") setBound(verdict.id);

  const refused = verdict.kind === "refuse";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes the native window once its workspace may no longer show the thread
  useEffect(() => {
    if (refused) onRefused();
  }, [refused, onRefused]);

  if (verdict.kind !== "show") return null;
  return (
    <BoundWorkspaceContext value={verdict.id}>
      {/* React moves a title to the head of the document it is drawn in: the native window's name.
          The workspace comes first, so a long thread title never cuts it off. */}
      <title>{verdict.label === null ? title : `${verdict.label} · ${title}`}</title>
      {children}
    </BoundWorkspaceContext>
  );
}
