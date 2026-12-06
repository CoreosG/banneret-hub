// Banneret Hub: the workspace a thread belongs to, from the machine's own state: its project's
// workspace, or for a No project thread the owner the machine's ownership map records. Never the
// workspace the window happens to show: a No project thread of another workspace is not this one's.
import type { ScopedThreadRef } from "@t3tools/contracts";

import { useProject, useQuietThreadShell } from "../../state/entities";
import { useScratchOwners } from "../scratchOwnership";
import { workspaceIdForThread } from "../workspaces.logic";
import { useWorkspaces } from "../workspacesStore";

/** The thread's workspace key (`personal` or a company's id), or null while no workspace owns it. */
export function useThreadOwningWorkspace(ref: ScopedThreadRef): string | null {
  const shell = useQuietThreadShell(ref);
  const project = useProject(
    shell ? { environmentId: ref.environmentId, projectId: shell.projectId } : null,
  );
  const workspaces = useWorkspaces();
  const owners = useScratchOwners((state) => state.byEnvironment);
  if (!shell || !project) return null;
  const id = workspaceIdForThread(
    { environmentId: ref.environmentId, id: shell.id, source: shell.source } as never,
    project,
    workspaces,
    owners,
  );
  // `undefined` is a thread no workspace owns yet; `null` is Personal.
  return id === undefined ? null : id === null ? "personal" : id;
}
