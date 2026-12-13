import {
  BanneretThreadMoveError,
  ThreadId,
  TaskLeaseError,
  type TaskLeaseResult,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { workspacesFilePath } from "../Workspaces.ts";
import { retryLockedRename } from "../retryLockedRename.ts";

const Ledger = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Array(ThreadId)));
const isTaskLeaseError = Schema.is(TaskLeaseError);
const decode = Schema.decodeEffect(Ledger);
const encode = Schema.encodeEffect(Ledger);
const location = Effect.gen(function* () {
  const path = yield* Path.Path;
  const dir = path.dirname(yield* workspacesFilePath);
  return { dir, file: path.join(dir, "thread-task-leases.json") };
});

const read = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const { file } = yield* location;
  return yield* fs.readFileString(file).pipe(
    Effect.flatMap(decode),
    Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed({} as typeof Ledger.Type)),
  );
});

const save = Effect.fn("ThreadLeaseOwnership.save")(function* (ledger: typeof Ledger.Type) {
  const fs = yield* FileSystem.FileSystem;
  const { dir, file } = yield* location;
  yield* fs.makeDirectory(dir, { recursive: true });
  yield* fs.writeFileString(`${file}.new`, yield* encode(ledger));
  yield* retryLockedRename(fs.rename(`${file}.new`, file));
}, Effect.uninterruptible);

/** The task as every claim path names it. Trackers differ between the board and its source. */
export interface LeasedTask {
  readonly relayOrigin: string;
  readonly host: string;
  readonly scope: string;
  readonly key: string;
}
const keyOf = (ref: LeasedTask) =>
  JSON.stringify([
    ref.relayOrigin,
    ref.host.trim().toLowerCase(),
    ref.scope.trim().toLowerCase(),
    ref.key.trim(),
  ]);

/** The threads that hold or held this task's lease on this Hub, in the order they took it. */
export const threadsHolding = Effect.fn("ThreadLeaseOwnership.holding")(function* (
  ref: LeasedTask,
) {
  return (yield* read)[keyOf(ref)] ?? [];
});

const lock = Semaphore.makeUnsafe(1);
export const withThreadLeaseLock = <A, E, R>(operation: Effect.Effect<A, E, R>) =>
  lock.withPermits(1)(operation);

// Called under the same lock as take and release so an unfinished take blocks a move.
export const requireNoThreadLease = Effect.fn("ThreadLeaseOwnership.requireNone")(function* (
  threadId: ThreadId,
) {
  const ledger = yield* read;
  if (Object.values(ledger).some((threads) => threads.includes(threadId)))
    return yield* new BanneretThreadMoveError({ message: "Release the task first" });
});

/**
 * Records the thread as a holder before a claim is sent. The result undoes the record when the claim
 * did not happen; the caller holds the lock.
 */
export const holdThreadLease = Effect.fn("ThreadLeaseOwnership.hold")(function* (
  ref: LeasedTask,
  threadId: ThreadId,
) {
  // A move that passed its lease check has the thread's handoff in "departing" until it ends.
  const threads = yield* Effect.serviceOption(ThreadManagementService);
  if (Option.isSome(threads)) {
    const shell = yield* threads.value
      .getThreadShell(threadId)
      .pipe(Effect.orElseSucceed(() => undefined));
    if (shell?.handoff?.state === "departing")
      return yield* new TaskLeaseError({
        reason: "refused",
        detail: "This thread is moving to another machine",
      });
  }
  const ledger = yield* read;
  const key = keyOf(ref);
  const owners = ledger[key] ?? [];
  if (owners.includes(threadId)) return Effect.void;
  yield* save({ ...ledger, [key]: [...owners, threadId] });
  return Effect.gen(function* () {
    const current = yield* read;
    const rest = (current[key] ?? []).filter((owner) => owner !== threadId);
    const next = { ...current, [key]: rest };
    if (rest.length === 0) delete next[key];
    yield* save(next);
  });
});

/** Forgets every holder of a task its source no longer holds for this person. Caller holds the lock. */
export const dropThreadLease = Effect.fn("ThreadLeaseOwnership.drop")(function* (ref: LeasedTask) {
  const ledger = { ...(yield* read) };
  const key = keyOf(ref);
  if (!Object.hasOwn(ledger, key)) return;
  delete ledger[key];
  yield* save(ledger);
});

/** A claim error other than `failed` says the claim did not happen. */
const claimDidNotHappen = (error: unknown) => isTaskLeaseError(error) && error.reason !== "failed";

/** The viewer has withdrawn and only the tracker assignment needs cleanup.
 * A failed withdrawal comment still leaves them among the claimants. */
export function onlyAssignmentRemains({ outcome, status }: TaskLeaseResult) {
  if (outcome !== "incomplete" || !status.actions.withdraw || !status.viewer || !status.lease)
    return false;
  const viewer = status.viewer.toLowerCase();
  return (
    status.lease.holder.toLowerCase() !== viewer &&
    !status.lease.claimants.some((login) => login.toLowerCase() === viewer)
  );
}

export const trackThreadTake = Effect.fn("ThreadLeaseOwnership.trackTake")(function* <E, R>(
  ref: LeasedTask,
  threadId: ThreadId,
  take: Effect.Effect<TaskLeaseResult, E, R>,
) {
  const undo = yield* holdThreadLease(ref, threadId);
  const result = yield* take.pipe(
    Effect.tapError((error) => (claimDidNotHappen(error) ? undo : Effect.void)),
  );
  if (result.outcome === "lost" || result.outcome === "withdrawn" || onlyAssignmentRemains(result))
    yield* undo;
  return result;
});

export const trackThreadRelease = <E, R>(
  ref: LeasedTask,
  release: Effect.Effect<TaskLeaseResult, E, R>,
) =>
  withThreadLeaseLock(
    Effect.gen(function* () {
      const result = yield* release;
      if (
        result.outcome === "released" ||
        result.outcome === "withdrawn" ||
        onlyAssignmentRemains(result)
      )
        yield* dropThreadLease(ref);
      return result;
    }),
  );
