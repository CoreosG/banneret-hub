import type { RunId } from "@t3tools/contracts";
import type { TimelineEntry } from "~/session-logic";

const isSteer = (entry: TimelineEntry) =>
  entry.kind === "message" &&
  entry.message.role === "user" &&
  (entry.message.inputIntent === "steer" ||
    entry.message.inputIntent === "promoted_queued_to_steer");

/**
 * The run a response starts under: a prompt that is not a steer, or a notification, starts one; any
 * other entry starts none. The same boundaries as the timeline's own `timelineEntryStartsResponse`
 * (a test keeps the two together).
 */
export function readBoundary(entry: TimelineEntry): RunId | null | undefined {
  const starts =
    (entry.kind === "message" && entry.message.role === "user" && !isSteer(entry)) ||
    (entry.kind === "work" && entry.entry.itemType === "notification");
  if (!starts) return undefined;
  if (entry.kind === "message") return entry.message.runId ?? null;
  return entry.kind === "work" ? (entry.entry.runId ?? null) : null;
}

export function keepApprovalsInTheirTurns(
  entries: ReadonlyArray<TimelineEntry>,
): ReadonlyArray<TimelineEntry> {
  const nextTurnByRun = new Map<RunId, number>();
  const approvalsByBoundary = new Map<number, TimelineEntry[]>();
  const moved = new Set<number>();
  let currentRun: RunId | null = null;
  for (const [index, entry] of entries.entries()) {
    const nextRun = readBoundary(entry);
    if (nextRun !== undefined) {
      if (currentRun !== null && currentRun !== nextRun) {
        nextTurnByRun.set(currentRun, index);
      }
      currentRun = nextRun;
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
