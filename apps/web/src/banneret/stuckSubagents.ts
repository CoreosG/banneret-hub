// Banneret Hub: subagents have no sidebar row, so the row they sit under says how many are stuck.
import { useAtomValue } from "@effect/atom-react";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { resolveListedAncestorThreadRef } from "@t3tools/client-runtime/state/threads";
import { STUCK_SUBAGENT_WINDOW_MS, type ScopedThreadRef } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { environmentThreadShells } from "../state/threads";

type Thread = Pick<
  EnvironmentThreadShell,
  | "id"
  | "environmentId"
  | "lineage"
  | "delegatedFrom"
  | "archivedAt"
  | "settledOverride"
  | "runtime"
  | "updatedAt"
>;

/** A subagent or delegated task that failed or was interrupted in the last day and is not settled. */
function isStuckChild(thread: Thread, now: number) {
  const child =
    (thread.lineage.relationshipToParent === "subagent" && thread.lineage.sideChat !== true) ||
    thread.delegatedFrom != null;
  const status = thread.runtime?.status;
  return (
    child &&
    (status === "failed" || status === "interrupted") &&
    thread.archivedAt === null &&
    thread.settledOverride !== "settled" &&
    now - Date.parse(thread.updatedAt) < STUCK_SUBAGENT_WINDOW_MS
  );
}

/** Stuck children by the key of the top-level thread each one sits under. */
export function stuckSubagentCounts(
  threads: ReadonlyArray<Thread>,
  now: number,
): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const thread of threads) {
    if (!isStuckChild(thread, now)) continue;
    const own = { environmentId: thread.environmentId, threadId: thread.id };
    const top = threadKey(resolveListedAncestorThreadRef(own, threads));
    // An orphan resolves to itself: it has no row to count on.
    if (top !== threadKey(own)) counts.set(top, (counts.get(top) ?? 0) + 1);
  }
  return counts;
}

/** What the row shows: nothing while the thread's own state is worse than a stuck child. */
export function stuckSubagentBadge(status: string | null, stuck: number): number {
  const worse =
    status === "approval" ||
    status === "input" ||
    status === "request" ||
    status === "limited" ||
    status === "failed";
  return worse ? 0 : stuck;
}

const countsAtom = Atom.make((get) =>
  stuckSubagentCounts(get(environmentThreadShells.quietThreadShellsAtom), Date.now()),
);
const countAtom = Atom.family((key: string) => Atom.make((get) => get(countsAtom).get(key) ?? 0));

export function useStuckSubagentCounts(): ReadonlyMap<string, number> {
  return useAtomValue(countsAtom);
}

export function useStuckSubagentCount(ref: ScopedThreadRef): number {
  return useAtomValue(countAtom(threadKey(ref)));
}
