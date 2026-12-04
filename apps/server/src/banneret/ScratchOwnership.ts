import {
  BANNERET_WORKSPACES_WS_METHODS,
  ScratchOwners,
  type ThreadId,
  scratchThreadWorkspaceId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import { readDesignations } from "./OrchestratorState.ts";
import { readForMemory, workspacesFilePath } from "./Workspaces.ts";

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
  yield* fs.writeFileString(file + ".new", yield* Schema.encodeEffect(json)(owners));
  yield* fs.rename(file + ".new", file);
  cache.set(file, owners);
  for (const queue of subscribers.get(file) ?? []) Queue.offerUnsafe(queue, undefined);
}, Effect.uninterruptible);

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

  const designations = yield* readDesignations.pipe(Effect.orElseSucceed(() => ({})));
  const candidates = new Map<ThreadId, string[]>();
  for (const [workspaceId, { main }] of Object.entries(designations)) {
    if (main === null) continue;
    candidates.set(main, [...(candidates.get(main) ?? []), workspaceId]);
  }
  const owners: ScratchOwners = Object.fromEntries(
    [...candidates].flatMap(([id, workspaces]) => {
      const [owner] = workspaces;
      return workspaces.length === 1 && owner !== undefined && owner !== "personal"
        ? [[id, owner]]
        : [];
    }),
  );
  yield* write(owners).pipe(Effect.ignoreCause({ log: true }));
  cache.set(file, owners);
  return owners;
});

export const readScratchOwners = lock.withPermits(1)(readOrSeed);
export const readScratchWorkspaceId = Effect.fn(function* (threadId: ThreadId) {
  return scratchThreadWorkspaceId(yield* readScratchOwners, threadId, yield* readForMemory);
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

const ownershipChanges = Stream.unwrap(
  Effect.gen(function* () {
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
    return Stream.fromQueue(queue).pipe(
      Stream.prepend([undefined]),
      // A client shows an unreadable store as a warning, never as hidden threads.
      Stream.mapEffect(() =>
        readScratchOwners.pipe(Effect.orElseSucceed(() => ({ unreadable: true as const }))),
      ),
    );
  }).pipe(Effect.orDie),
);

export const scratchOwnershipRpcHandlers = {
  [BANNERET_WORKSPACES_WS_METHODS.scratchOwners]: () => ownershipChanges,
};
