// Banneret Hub: a memory option on an agent-made thread must hold before the thread's first turn reads
// anything. The creating tool call registers what it asked for here before it creates anything. Until
// the grant is saved, a thread made during the call reads no memory: it takes its grant when exactly one
// request could be its own, and otherwise nothing, so it can never run at a wider default.
import type { EnvironmentId, MemoryBox, MemoryBoxes, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { grantCreatedMemory, storedThreadMemory } from "../plugins/threadSettings.ts";

export interface PendingGrant {
  /** The creating thread, or "person" for a call made outside a thread. */
  readonly creator: string;
  readonly startedAt: number;
  /** What each thread in the call asked for. */
  readonly asks: ReadonlyArray<MemoryBoxes>;
}
const inFlight = new Set<PendingGrant>();
/** Threads whose grant could not be saved: they stay with no memory. */
const refused = new Set<string>();

export const refuseMemory = (thread: string) => void refused.add(thread);

export const withPendingGrant = <A, E, R>(
  creator: string,
  asks: ReadonlyArray<MemoryBoxes>,
  effect: Effect.Effect<A, E, R>,
) =>
  Effect.acquireUseRelease(
    Effect.map(Clock.currentTimeMillis, (startedAt) => {
      const pending: PendingGrant = { creator, startedAt, asks };
      inFlight.add(pending);
      return pending;
    }),
    () => effect,
    (pending) => Effect.sync(() => void inFlight.delete(pending)),
  );

/**
 * The boxes a thread must read now because of a creation call in flight, or undefined when none applies.
 * A thread made after the call started, by that creator, with no saved boxes of its own, takes its
 * request's boxes when the call made exactly one request, and reads nothing otherwise.
 */
export const claimedBoxes = Effect.fn("BanneretMemory.claimedBoxes")(function* (
  thread: ThreadId,
  environment?: EnvironmentId,
) {
  if (refused.has(thread)) return [] as ReadonlyArray<MemoryBox>;
  if (inFlight.size === 0) return undefined;
  if ((yield* storedThreadMemory(thread)) !== undefined) return undefined;
  const threads = yield* ThreadManagementService;
  const shell = yield* threads.getThreadShell(thread);
  if (!shell || shell.creationSource !== "mcp") return undefined;
  const made = DateTime.toEpochMillis(shell.createdAt);
  const first = (yield* threads.getThreadRecords(thread, ["messages"], { messageRoles: ["user"] }))
    .messages[0];
  const creator = first?.senderThreadId ?? shell.lineage.parentThreadId ?? "person";
  const mine = [...inFlight].filter((p) => p.creator === creator && p.startedAt <= made);
  if (mine.length === 0) return undefined;
  const [only] = mine;
  if (mine.length === 1 && only!.asks.length === 1)
    return (yield* grantCreatedMemory({
      creator: creator === "person" ? undefined : (creator as ThreadId),
      created: thread,
      projectId: shell.projectId,
      requested: only!.asks[0]!,
      ...(environment ? { environment } : {}),
    })).boxes;
  return [] as ReadonlyArray<MemoryBox>;
});
