// @effect-diagnostics nodeBuiltinImport:off - a synchronous hash fingerprints the previewed file; a random id names each temp file.
import * as NodeCrypto from "node:crypto";
import {
  BANNERET_WORKSPACES_WS_METHODS,
  ScratchOwners,
  ScratchOwnersRepairError,
  type ScratchOwnersRepairInput,
  type ScratchOwnersRepairResult,
  ThreadId,
  UNASSIGNED_SCRATCH_OWNER,
  scratchThreadWorkspaceId,
} from "@t3tools/contracts";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import { heldContinuations } from "./HeldContinuations.ts";
import { readDesignations } from "./OrchestratorState.ts";
import {
  existingThreadIds,
  scratchRepairListing,
  type ScratchRepairListing,
} from "./scratchRepairListing.ts";
import { readForMemory, workspacesFilePath } from "./Workspaces.ts";
import { retryLockedRename } from "./retryLockedRename.ts";

const json = Schema.fromJsonString(ScratchOwners);
class ScratchOwnerConflict extends Schema.TaggedError<ScratchOwnerConflict>()(
  "ScratchOwnerConflict",
  {
    threadId: Schema.String,
  },
) {}
const lock = Semaphore.makeUnsafe(1);
const cache = new Map<string, ScratchOwners>();
const subscribers = new Map<string, Set<Queue.Queue<void>>>();
const location = Effect.gen(function* () {
  const path = yield* Path.Path;
  const dir = path.dirname(yield* workspacesFilePath);
  return { dir, file: path.join(dir, "scratch-owners.json") };
});

const write = Effect.fn(function* (owners: ScratchOwners) {
  const { dir, file } = yield* location;
  const fs = yield* FileSystem.FileSystem;
  yield* fs.makeDirectory(dir, { recursive: true });
  // A temp name of its own, so no two writers share one.
  const temp = `${file}.${NodeCrypto.randomUUID()}.new`;
  const text = yield* Schema.encodeEffect(json)(owners);
  yield* fs.writeFileString(temp, text).pipe(
    Effect.andThen(retryLockedRename(fs.rename(temp, file))),
    Effect.tapError(() => Effect.ignore(fs.remove(temp))),
  );
  cache.set(file, owners);
  for (const queue of subscribers.get(file) ?? []) Queue.offerUnsafe(queue, undefined);
}, Effect.uninterruptible);

/** Each unambiguous main orchestrator designation, as the owner of its thread. */
const designatedOwners = Effect.gen(function* () {
  const designations = yield* readDesignations.pipe(Effect.orElseSucceed(() => ({})));
  const candidates = new Map<ThreadId, string[]>();
  for (const [workspaceId, { main }] of Object.entries(designations)) {
    if (main === null) continue;
    candidates.set(main, [...(candidates.get(main) ?? []), workspaceId]);
  }
  return Object.fromEntries(
    [...candidates].flatMap(([id, workspaces]) => {
      const [owner] = workspaces;
      return workspaces.length === 1 && owner !== undefined && owner !== "personal"
        ? [[id, owner]]
        : [];
    }),
  ) as ScratchOwners;
});

const readOrSeed = Effect.gen(function* () {
  const { file } = yield* location;
  const fs = yield* FileSystem.FileSystem;
  const cached = cache.get(file);
  if (cached !== undefined) return cached;
  const fileOwners = yield* fs.readFileString(file).pipe(
    // An empty file holds no owners, like a missing one: every No project thread is in Personal.
    Effect.flatMap((text) =>
      text.trim() === "" ? Effect.undefined : Schema.decodeEffect(json)(text),
    ),
    Effect.catchReason("PlatformError", "NotFound", () => Effect.undefined),
    // An unreadable file leaves every No project thread's workspace unknown, so reads fail until it
    // is repaired. Removing it instead would put every No project thread in Personal.
    Effect.tapError((error) =>
      Effect.logWarning(
        `Could not read scratch ownership at ${file}; No project threads stay closed.`,
        error,
      ),
    ),
  );
  if (fileOwners !== undefined) {
    cache.set(file, fileOwners);
    return fileOwners;
  }

  const owners = yield* designatedOwners;
  yield* write(owners).pipe(Effect.ignoreCause({ log: true }));
  cache.set(file, owners);
  return owners;
});

export const readScratchOwners = lock.withPermits(1)(readOrSeed);
/** The threads whose owner was lost. Reading failure counts as none: an unreadable store hides threads elsewhere. */
export const unassignedScratchIds = readScratchOwners.pipe(
  Effect.map(
    (owners) =>
      new Set(
        Object.entries(owners)
          .filter(([, owner]) => owner === UNASSIGNED_SCRATCH_OWNER)
          .map(([id]) => id),
      ),
  ),
  Effect.orElseSucceed(() => new Set<string>()),
);
/** The thread's owner was lost: nothing but the person's own devices may place it in a workspace. */
export class ScratchOwnerUnassigned extends Schema.TaggedError<ScratchOwnerUnassigned>()(
  "ScratchOwnerUnassigned",
  { threadId: Schema.String },
) {}
export const readScratchWorkspaceId = Effect.fn(function* (threadId: ThreadId) {
  const owner = scratchThreadWorkspaceId(yield* readScratchOwners, threadId, yield* readForMemory);
  // The unassigned marker is no string, so it is never read as Personal.
  if (typeof owner === "object" && owner !== null)
    return yield* new ScratchOwnerUnassigned({ threadId });
  return owner;
});

/** The reservation precedes creation, so a failed start can safely retry with the same id. */
export const recordScratchOwner = (threadId: ThreadId, workspaceId: string, requireMatch = false) =>
  lock.withPermits(1)(
    Effect.gen(function* () {
      const owners = yield* readOrSeed;
      if (Object.hasOwn(owners, threadId)) {
        if (requireMatch && owners[threadId] !== workspaceId)
          return yield* new ScratchOwnerConflict({ threadId });
        return;
      }
      // Personal uses the empty sidecar entry, but checks for another reservation above.
      if (workspaceId === "personal") return;
      yield* write({ ...owners, [threadId]: workspaceId });
    }),
  );

/** An explicit Personal owner supersedes an older named owner carried in the shell. */
export const moveScratchOwner = (threadId: ThreadId, workspaceId: string) =>
  lock.withPermits(1)(
    Effect.gen(function* () {
      const current = yield* readOrSeed;
      yield* write({ ...current, [threadId]: workspaceId });
    }),
  );

export const clearScratchOwner = (threadId: ThreadId) =>
  lock.withPermits(1)(
    Effect.gen(function* () {
      const current = yield* readOrSeed;
      if (!Object.hasOwn(current, threadId)) return;
      const owners = { ...current };
      delete owners[threadId];
      yield* write(owners);
    }),
  );

/**
 * One import of a thread at a time, so a failed attempt never settles another's reservation. Held
 * around the whole reserve, import and settle sequence; the owners lock below is taken inside it.
 */
const importLocks = Effect.runSync(KeyedLock.make<ThreadId>());
export const withImportLock = importLocks.withLock;
/** Threads whose import has reserved an unassigned mark and not yet settled. */
const reserved = new Set<string>();
/** Counts reservations and settlements, so a sweep can tell an import ran while it looked. */
let churn = 0;

/** Marks a thread about to be imported unassigned, before it exists. */
export const reserveUnassigned = (threadId: ThreadId) =>
  lock.withPermits(1)(
    Effect.gen(function* () {
      const owners = yield* readOrSeed;
      yield* write({ ...owners, [threadId]: UNASSIGNED_SCRATCH_OWNER });
      reserved.add(threadId);
      churn += 1;
    }),
  );

/** Ends a reservation. `remove` drops the mark too, only while it is still the unassigned one. */
export const settleReservation = (threadId: ThreadId, remove: boolean) =>
  lock.withPermits(1)(
    Effect.gen(function* () {
      reserved.delete(threadId);
      churn += 1;
      if (!remove) return;
      const owners = yield* readOrSeed;
      if (owners[threadId] !== UNASSIGNED_SCRATCH_OWNER) return;
      const next = { ...owners };
      delete next[threadId];
      yield* write(next);
    }),
  );

/**
 * Drops unassigned marks of threads that do not exist, which a crash between a reservation and the
 * thread's creation leaves behind. Never a reserved mark, and nothing at all when a reservation
 * began or ended while `existing` was read: a thread made since would be missing from it.
 */
export const dropPhantomUnassigned = Effect.fn("Banneret.dropPhantomUnassigned")(function* <E>(
  existing: Effect.Effect<ReadonlySet<string>, E>,
) {
  const owners = yield* readScratchOwners;
  if (!Object.values(owners).includes(UNASSIGNED_SCRATCH_OWNER)) return;
  const before = churn;
  const present = yield* existing;
  yield* lock.withPermits(1)(
    Effect.gen(function* () {
      if (churn !== before) return;
      const current = yield* readOrSeed;
      const phantoms = Object.entries(current).filter(
        ([id, owner]) =>
          owner === UNASSIGNED_SCRATCH_OWNER && !reserved.has(id) && !present.has(id),
      );
      if (phantoms.length === 0) return;
      const next = { ...current };
      for (const [id] of phantoms) delete next[id as ThreadId];
      yield* write(next);
    }),
  );
});

const isThreadId = Schema.is(ThreadId);

/**
 * What an unreadable file still names: each entry whose thread id is valid and whose owner is Personal
 * or a workspace this machine has a record of (a deleted one included, which reads as Personal by
 * design). Any other value is a lost entry. A file that is not a JSON object yields nothing.
 */
function recoverScratchOwners(text: string, known: (workspaceId: string) => boolean) {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    return { owners: {} as ScratchOwners, dropped: null };
  const entries = Object.entries(parsed);
  const kept = entries.filter(
    (entry): entry is [ThreadId, string] =>
      isThreadId(entry[0]) && typeof entry[1] === "string" && known(entry[1]),
  );
  return {
    owners: Object.fromEntries(kept) as ScratchOwners,
    dropped: entries.length - kept.length,
  };
}

const repairError = (message: string) => new ScratchOwnersRepairError({ message });

/**
 * Previews, or with the previewed fingerprint applies, the repair of an unreadable store and the
 * assignment of threads with no owner. A thread nothing durable names an owner for is recorded as
 * unassigned, never Personal. The listing is read before the lock, which the thread views wait on.
 */
export const repairScratchOwners = (
  input: ScratchOwnersRepairInput,
  listingEffect: Effect.Effect<
    ScratchRepairListing,
    ScratchOwnersRepairError,
    Effect.Services<typeof readForMemory>
  > = scratchRepairListing,
) =>
  Effect.flatMap(listingEffect, (listing) =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        const { file } = yield* location;
        const fs = yield* FileSystem.FileSystem;
        const bytes = yield* fs.readFile(file).pipe(
          Effect.catchReason("PlatformError", "NotFound", () => Effect.undefined),
          Effect.mapError(() => repairError(`Could not read ${file}.`)),
        );
        const fingerprint =
          bytes === undefined ? "" : NodeCrypto.createHash("sha256").update(bytes).digest("hex");
        const text = bytes === undefined ? "" : new TextDecoder().decode(bytes);
        const workspaces = yield* readForMemory.pipe(
          Effect.mapError(() => repairError("Could not read this machine's workspaces.")),
        );
        const titles = new Map(listing.threads.map((thread) => [thread.threadId, thread.title]));
        const decoded = text.trim() === "" ? Option.some({}) : Schema.decodeOption(json)(text);
        const damaged = Option.isNone(decoded);
        let owners: ScratchOwners = Option.getOrElse(decoded, () => ({}));
        let kept = 0;
        let dropped: number | null = 0;
        let seeded = 0;
        if (damaged) {
          const recovered = recoverScratchOwners(
            text,
            (id) => id === "personal" || workspaces.some((workspace) => workspace.id === id),
          );
          const designated = yield* designatedOwners;
          const fromDesignations = Object.entries(designated).filter(
            ([id]) => !Object.hasOwn(recovered.owners, id),
          );
          kept = Object.keys(recovered.owners).length;
          dropped = recovered.dropped;
          seeded = fromDesignations.length;
          owners = { ...Object.fromEntries(fromDesignations), ...recovered.owners };
        }
        // A thread nothing above names an owner for is not Personal until a person says so.
        const open: ReadonlyArray<ThreadId> = damaged
          ? listing.threads
              .map((thread) => thread.threadId)
              .filter((id) => !Object.hasOwn(owners, id))
          : (Object.keys(owners) as ThreadId[]).filter(
              (id) => owners[id] === UNASSIGNED_SCRATCH_OWNER,
            );
        const unassigned = (ids: ReadonlyArray<ThreadId>) =>
          ids.map((threadId) => ({ threadId, title: titles.get(threadId) ?? "" }));
        const result = (
          state: ScratchOwnersRepairResult["state"],
          left: ReadonlyArray<ThreadId>,
          continuable: ScratchOwnersRepairResult["continuable"] = [],
        ): ScratchOwnersRepairResult => ({
          state,
          kept,
          dropped,
          seeded,
          fingerprint,
          unassigned: unassigned(left),
          targets: listing.targets,
          continuable,
        });
        if (!damaged && open.length === 0) return result("readable", []);
        if (input.confirm === undefined && input.assign === undefined)
          return result("preview", open);
        if (input.confirm !== fingerprint)
          return yield* repairError("The file changed since the preview. Review the repair again.");
        const assign = input.assign ?? {};
        const targets = new Set(listing.targets.map((target) => target.id));
        for (const [threadId, owner] of Object.entries(assign))
          if (!open.includes(threadId as ThreadId) || !targets.has(owner))
            return yield* repairError("That choice is not available. Review the repair again.");
        const next: ScratchOwners = {
          ...owners,
          ...Object.fromEntries(open.map((id) => [id, assign[id] ?? UNASSIGNED_SCRATCH_OWNER])),
        };
        let backup: string | undefined;
        if (damaged && bytes !== undefined) {
          const stamp = DateTime.formatIso(yield* DateTime.now).replace(/[:.]/g, "-");
          backup = `${file}.${stamp}.bak`;
          const target = backup;
          yield* fs
            .writeFile(target, bytes, { flag: "wx", mode: 0o600 })
            .pipe(Effect.mapError(() => repairError(`Could not back the file up to ${target}.`)));
        }
        yield* write(next).pipe(
          Effect.mapError(() =>
            repairError(
              `Could not write ${file}.${backup === undefined ? "" : ` The backup is ${backup}.`}`,
            ),
          ),
        );
        // The hand-offs this repair assigned that held their continuation back: the person may send it now.
        const held = yield* heldContinuations(open.filter((id) => assign[id] !== undefined)).pipe(
          Effect.orElseSucceed(() => []),
        );
        return {
          ...result(
            "repaired",
            open.filter((id) => assign[id] === undefined),
            held.map(({ threadId, title, prompt }) => ({
              threadId,
              title: titles.get(threadId) ?? title,
              prompt,
            })),
          ),
          ...(backup === undefined ? {} : { backup }),
        };
      }),
    ),
  );

// A repair from the CLI or by hand happens outside this process; recheck while unreadable.
const UNREADABLE_RECHECK = Duration.seconds(10);
const isUnreadable = (value: object) => "unreadable" in value && value.unreadable === true;

const sweep = dropPhantomUnassigned(existingThreadIds).pipe(Effect.ignore);

const ownershipChanges = Stream.unwrap(
  Effect.gen(function* () {
    yield* sweep;
    const { file } = yield* location;
    const queue = yield* Queue.sliding<void>(1);
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        const listeners = subscribers.get(file) ?? new Set<Queue.Queue<void>>();
        listeners.add(queue);
        subscribers.set(file, listeners);
        return listeners;
      }),
      (listeners) =>
        Effect.sync(() => {
          listeners.delete(queue);
          if (listeners.size === 0) subscribers.delete(file);
        }),
    );
    const scope = yield* Effect.scope;
    return Stream.fromQueue(queue).pipe(
      Stream.prepend([undefined]),
      // A client shows an unreadable store as a warning, never as hidden threads.
      Stream.mapEffect(() =>
        readScratchOwners.pipe(
          Effect.catch(() =>
            Queue.offer(queue, undefined).pipe(
              Effect.delay(UNREADABLE_RECHECK),
              Effect.forkIn(scope),
              Effect.as({ unreadable: true as const }),
            ),
          ),
        ),
      ),
      Stream.changesWith((a, b) => isUnreadable(a) && isUnreadable(b)),
    );
  }).pipe(Effect.orDie),
);

/** `personSession`: whether the calling session is a person's; only a person repairs the store. */
export const scratchOwnershipRpcHandlers = (
  personSession: Effect.Effect<boolean>,
  listing?: Parameters<typeof repairScratchOwners>[1],
) => ({
  [BANNERET_WORKSPACES_WS_METHODS.scratchOwners]: () => ownershipChanges,
  [BANNERET_WORKSPACES_WS_METHODS.scratchOwnersRepair]: (input: ScratchOwnersRepairInput) =>
    Effect.flatMap(Effect.andThen(sweep, personSession), (person) =>
      person
        ? repairScratchOwners(input, listing)
        : Effect.fail(repairError("Only a person can repair this, from the Hub or the t3 CLI.")),
    ),
});
