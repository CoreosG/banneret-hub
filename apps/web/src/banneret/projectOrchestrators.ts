// Banneret Hub: which thread is a project's orchestrator, read from the saved designations alone.
// The sidebar row and the folder list both start from it, so a folder holding nothing else still renders.
import { ThreadId } from "@t3tools/contracts";

import type { SidebarProjectSnapshot } from "../sidebarProjectGrouping";
import { readThreadShell } from "../state/entities";
import { relayKey } from "./enrolmentStore";
import { isInactiveDesignation } from "./OrchestratorMarker";
import { useOrchestrators } from "./orchestratorStore";

export const SEPARATOR = "\u0001";

/**
 * The environment, relay origin and thread of the first member project that has an orchestrator, as
 * one string. A thread that is also the main orchestrator is left to the main orchestrator's row.
 */
export function designationOf(
  byRelay: ReturnType<typeof useOrchestrators.getState>["byRelay"],
  group: SidebarProjectSnapshot,
) {
  for (const member of group.memberProjects) {
    const prefix = relayKey({ environmentId: member.environmentId, relayOrigin: "" });
    for (const [key, designations] of Object.entries(byRelay)) {
      const threadId = key.startsWith(prefix) ? designations.projects[member.id] : undefined;
      if (threadId && threadId !== designations.main)
        return [member.environmentId, key.slice(prefix.length), threadId].join(SEPARATOR);
    }
  }
  return null;
}

/**
 * Whether the sidebar keeps a folder with no active thread. A project always stays, with every
 * thread settled or none at all; only No project hides. An archived project stays while the sidebar
 * is filtered to it, or while its orchestrator is its only thread and the row needs the folder.
 */
export function keepEmptyFolder(group: SidebarProjectSnapshot, scoped: boolean) {
  if (group.isScratch) return false;
  if (scoped || !group.archived) return true;
  const [machine, , thread] =
    designationOf(useOrchestrators.getState().byRelay, group)?.split(SEPARATOR) ?? [];
  const member = group.memberProjects.find((project) => project.environmentId === machine);
  const shell =
    member && thread
      ? readThreadShell({ environmentId: member.environmentId, threadId: ThreadId.make(thread) })
      : null;
  return shell !== null && !isInactiveDesignation(shell);
}
