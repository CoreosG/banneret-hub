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
 * Whether a project may keep its folder with no active thread; never true for No project. An
 * archived project may only while the sidebar is filtered to it, or while its orchestrator is its
 * only thread and the row needs the folder. `sidebarQuietProjects.tsx` decides what the eye shows.
 */
export function keepEmptyFolder(group: SidebarProjectSnapshot, scoped: boolean) {
  if (group.isScratch) return false;
  return scoped || !group.archived || hasActiveOrchestrator(group);
}

export function hasActiveOrchestrator(group: SidebarProjectSnapshot) {
  const [machine, , thread] =
    designationOf(useOrchestrators.getState().byRelay, group)?.split(SEPARATOR) ?? [];
  const member = group.memberProjects.find((project) => project.environmentId === machine);
  const shell =
    member && thread
      ? readThreadShell({ environmentId: member.environmentId, threadId: ThreadId.make(thread) })
      : null;
  return shell !== null && !isInactiveDesignation(shell);
}
