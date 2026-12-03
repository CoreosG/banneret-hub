import type { RunId } from "@t3tools/contracts";
import type { TimelineEntry } from "~/session-logic";

export function keepApprovalsInTheirTurns(
  entries: ReadonlyArray<TimelineEntry>,
  startsResponse: (entry: TimelineEntry) => boolean,
): ReadonlyArray<TimelineEntry> {
  const nextTurnByRun = new Map<RunId, number>();
  const approvalsByBoundary = new Map<number, TimelineEntry[]>();
  const moved = new Set<number>();
  let currentRun: RunId | null = null;
  for (const [index, entry] of entries.entries()) {
    if (entry.kind === "message" && startsResponse(entry)) {
      if (currentRun != null && currentRun !== entry.message.runId) {
        nextTurnByRun.set(currentRun, index);
      }
      currentRun = entry.message.runId ?? null;
    }
    if (entry.kind !== "work" || entry.entry.itemType !== "approval_request") continue;
    const runId = entry.entry.runId;
    if (runId == null || runId === currentRun) continue;
    const boundary = nextTurnByRun.get(runId);
    if (boundary === undefined) continue;
    const approvals = approvalsByBoundary.get(boundary) ?? [];
    approvals.push(entry);
    approvalsByBoundary.set(boundary, approvals);
    moved.add(index);
  }

  if (moved.size === 0) return entries;
  return entries.flatMap((entry, index) =>
    moved.has(index) ? [] : [...(approvalsByBoundary.get(index) ?? []), entry],
  );
}
