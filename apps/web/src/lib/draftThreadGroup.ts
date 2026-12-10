import type { EnvironmentId, ThreadGroup } from "@t3tools/contracts";

import { threadsInActiveWorkspace } from "../banneret/threadGroupScope";
import type { WorkspaceBinding } from "../banneret/workspaces.logic";
import { readEnvironmentThreadGroupsEnabled, readThreadShells } from "../state/entities";

/**
 * The group a group draft's first send starts its thread in, under the group's current name.
 * Undefined when the draft has no group, the machine it sends to has Thread groups off, or the
 * draft moved to another workspace than the group's.
 */
export function draftSendGroup(
  group: ThreadGroup | undefined,
  environmentId: EnvironmentId,
  workspace: WorkspaceBinding,
): ThreadGroup | undefined {
  if (!group || !readEnvironmentThreadGroupsEnabled(environmentId)) return undefined;
  const members = readThreadShells().filter((thread) => thread.group?.id === group.id);
  if (threadsInActiveWorkspace(members, workspace).length !== members.length) return undefined;
  return members[0]?.group ?? group;
}
