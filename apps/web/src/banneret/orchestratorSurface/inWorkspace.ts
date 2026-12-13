// Banneret Hub: whether a thread on this machine belongs to the workspace an orchestrator works in. A machine
// holds threads of Personal and of every company it has joined, so a held call, a question or a deep link is
// shown in a workspace's Needs you only when its thread is that workspace's, and visible.
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";

import { readProject, readThreadShell } from "../../state/entities";
import { useScratchOwners } from "../scratchOwnership";
import { workspaceIdForThread } from "../workspaces.logic";
import { currentWorkspaces } from "../workspacesStore";

/** `here` in this workspace; `other` on this machine but not here, or not visible; `absent` not loaded. */
export type ThreadPlace = "here" | "other" | "absent";

/** `workspaceId` is `null` for Personal. */
export function threadPlace(
  environmentId: string,
  threadId: string,
  workspaceId: string | null,
  workspaces = currentWorkspaces(),
  owners = useScratchOwners.getState().byEnvironment,
): ThreadPlace {
  const ref = { environmentId: environmentId as EnvironmentId, threadId: threadId as ThreadId };
  const shell = readThreadShell(ref);
  if (shell === null) return "absent";
  const project = readProject({ environmentId: ref.environmentId, projectId: shell.projectId });
  if (project === null) return "absent";
  if (shell.archivedAt || shell.deletedAt) return "other";
  const of = workspaceIdForThread(shell, project, workspaces, owners);
  return of === workspaceId ? "here" : "other";
}
