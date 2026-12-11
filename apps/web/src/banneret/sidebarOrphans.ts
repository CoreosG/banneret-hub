// Banneret Hub: delegated agents have no sidebar row. A task a linked machine delegated here whose
// parent this app cannot list gets none either; one that needs the person is gathered under a single
// row instead. The sidebar's search finds all of them.
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { filterSearchableThreads } from "@t3tools/client-runtime/state/thread-search";
import { backgroundWorkNeedsUserAction } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";

import { useDelegatedUnderParent } from "../state/entities";

type Thread = Pick<
  EnvironmentThreadShell,
  | "id"
  | "environmentId"
  | "delegatedFrom"
  | "settledOverride"
  | "runtime"
  | "hasPendingApprovals"
  | "hasPendingUserInput"
  | "pendingSubagentRequest"
  | "pendingBackgroundTasks"
>;

/** Its parent was deleted or archived, or sits on a machine that is not linked here. */
function isOrphan(thread: Thread, underParent: ReadonlySet<string>) {
  return (
    thread.delegatedFrom != null &&
    !underParent.has(threadKey({ environmentId: thread.environmentId, threadId: thread.id }))
  );
}

/** Waiting for the person, or failed or interrupted and not yet settled. */
function needsPerson(thread: Thread) {
  if (
    thread.hasPendingApprovals ||
    thread.hasPendingUserInput ||
    thread.pendingSubagentRequest != null ||
    backgroundWorkNeedsUserAction(thread.pendingBackgroundTasks ?? [])
  )
    return true;
  const status = thread.runtime?.status;
  return (status === "failed" || status === "interrupted") && thread.settledOverride !== "settled";
}

/** The threads that may have a row: every one but an orphan. */
export function withoutOrphans<T extends Thread>(
  threads: ReadonlyArray<T>,
  underParent: ReadonlySet<string>,
): ReadonlyArray<T> {
  const rows = threads.filter((thread) => !isOrphan(thread, underParent));
  return rows.length === threads.length ? threads : rows;
}

/** The orphans that need the person, themselves or through a stuck subagent under them. */
export function orphansNeedingPerson<T extends Thread>(
  threads: ReadonlyArray<T>,
  underParent: ReadonlySet<string>,
  stuckUnder: ReadonlyMap<string, number>,
): ReadonlyArray<T> {
  return threads.filter(
    (thread) =>
      isOrphan(thread, underParent) &&
      (needsPerson(thread) ||
        stuckUnder.has(threadKey({ environmentId: thread.environmentId, threadId: thread.id }))),
  );
}

type Searched = Pick<
  EnvironmentThreadShell,
  "id" | "environmentId" | "projectId" | "lineage" | "delegatedFrom" | "archivedAt" | "handoff"
>;

/**
 * What a sidebar search looks through: the top-level threads among the `listed`, and every
 * delegated agent in the chosen projects.
 */
export function sidebarSearchCandidates<T extends Searched>(
  listed: ReadonlyArray<T>,
  threads: ReadonlyArray<T>,
  scopedProjectKeys: ReadonlySet<string> | null,
): T[] {
  const agents = threads.filter(
    (thread) =>
      thread.archivedAt === null &&
      thread.lineage.sideChat !== true &&
      thread.lineage.workflowStep !== true &&
      (thread.lineage.relationshipToParent === "subagent" || thread.delegatedFrom != null) &&
      (scopedProjectKeys === null ||
        scopedProjectKeys.has(`${thread.environmentId}:${thread.projectId}`)),
  );
  return [...filterSearchableThreads(listed), ...agents];
}

/** The sidebar's list without orphans. A search keeps them, so they can still be found. */
export function useWithoutOrphans<T extends Thread>(
  threads: ReadonlyArray<T>,
  searching: boolean,
): ReadonlyArray<T> {
  const underParent = useDelegatedUnderParent();
  return searching ? threads : withoutOrphans(threads, underParent);
}
