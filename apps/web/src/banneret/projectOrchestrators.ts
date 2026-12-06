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
 * Whether the sidebar keeps an empty folder. A project whose orchestrator is its only thread has
 * no thread left once the row shows it, and its folder must stay for the row to stay.
 */
export function keepEmptyFolder(group: SidebarProjectSnapshot, scoped: boolean) {
  if (group.isScratch) return false;
  if (scoped || (group.pinned && !group.archived)) return true;
  const [machine, , thread] =
    designationOf(useOrchestrators.getState().byRelay, group)?.split(SEPARATOR) ?? [];
  const member = group.memberProjects.find((project) => project.environmentId === machine);
  const shell =
    member && thread
      ? readThreadShell({ environmentId: member.environmentId, threadId: ThreadId.make(thread) })
      : null;
  return shell !== null && !isInactiveDesignation(shell);
}
