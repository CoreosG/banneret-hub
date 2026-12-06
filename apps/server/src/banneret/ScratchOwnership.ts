// @effect-diagnostics nodeBuiltinImport:off - a synchronous hash fingerprints the previewed file.
import * as NodeCrypto from "node:crypto";
import {
  BANNERET_WORKSPACES_WS_METHODS,
  ScratchOwners,
  ScratchOwnersRepairError,
  type ScratchOwnersRepairResult,
  ThreadId,
  scratchThreadWorkspaceId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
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

const isThreadId = Schema.is(ThreadId);
const usable = (entry: [string, unknown]): entry is [ThreadId, string] =>
  isThreadId(entry[0]) && typeof entry[1] === "string" && entry[1].trim() !== "";
// Quoted "key": "value" pairs, for a file that is no longer JSON at all.
const PAIR = /"((?:[^"\\\n]|\\.)*)"\s*:\s*"((?:[^"\\\n]|\\.)*)"/g;
const unquote = (text: string) => {
  try {
    return JSON.parse(`"${text}"`) as string;
  } catch {
    return "";
  }
};

/** What an unreadable file still holds: its valid entries, and how many it holds that are not. */
export function recoverScratchOwners(text: string) {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = undefined;
  }
  if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
    const entries = Object.entries(parsed);
    const kept = entries.filter(usable);
    return { owners: Object.fromEntries(kept), dropped: entries.length - kept.length };
  }
  const pairs = [...text.matchAll(PAIR)].map(([, key, value]): [string, unknown] => [
    unquote(key ?? ""),
    unquote(value ?? ""),
  ]);
  return { owners: Object.fromEntries(pairs.filter(usable)), dropped: null };
}

const repairError = (message: string) => new ScratchOwnersRepairError({ message });
const readable = (fingerprint: string): ScratchOwnersRepairResult => ({
  state: "readable",
  kept: 0,
  dropped: 0,
  seeded: 0,
  fingerprint,
});

/**
 * Previews, or with the previewed fingerprint applies, the repair of an unreadable store. The file
 * is copied next to itself first and never deleted. Threads with no recovered owner go to Personal.
 */
export const repairScratchOwners = (confirm?: string) =>
  lock.withPermits(1)(
    Effect.gen(function* () {
      const { file } = yield* location;
      const fs = yield* FileSystem.FileSystem;
      if (cache.has(file)) return readable("");
      const bytes = yield* fs.readFile(file).pipe(
        Effect.catchReason("PlatformError", "NotFound", () => Effect.undefined),
        Effect.mapError(() => repairError(`Could not read ${file}.`)),
      );
      if (bytes === undefined) return readable("");
      const fingerprint = NodeCrypto.createHash("sha256").update(bytes).digest("hex");
      const text = new TextDecoder().decode(bytes);
      if (text.trim() === "" || Schema.decodeOption(json)(text)._tag === "Some")
        return readable(fingerprint);
      const recovered = recoverScratchOwners(text);
      const designated = yield* designatedOwners;
      const seededIds = Object.keys(designated).filter(
        (id) => !Object.hasOwn(recovered.owners, id),
      );
      const preview: ScratchOwnersRepairResult = {
        state: "preview",
        kept: Object.keys(recovered.owners).length,
        dropped: recovered.dropped,
        seeded: seededIds.length,
        fingerprint,
      };
      if (confirm === undefined) return preview;
      if (confirm !== fingerprint)
        return yield* repairError("The file changed since the preview. Review the repair again.");
      const stamp = DateTime.formatIso(yield* DateTime.now).replace(/[:.]/g, "-");
      const backup = `${file}.${stamp}.bak`;
      yield* fs
        .writeFile(backup, bytes, { flag: "wx" })
        .pipe(Effect.mapError(() => repairError(`Could not back the file up to ${backup}.`)));
      yield* write({ ...designated, ...recovered.owners }).pipe(
        Effect.mapError(() => repairError(`Could not write ${file}. The backup is ${backup}.`)),
      );
      return { ...preview, state: "repaired" as const, backup };
    }),
  );

// A repair from the CLI or by hand happens outside this process; recheck while unreadable.
const UNREADABLE_RECHECK = Duration.seconds(10);
const isUnreadable = (value: object) => "unreadable" in value && value.unreadable === true;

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
export const scratchOwnershipRpcHandlers = (personSession: Effect.Effect<boolean>) => ({
  [BANNERET_WORKSPACES_WS_METHODS.scratchOwners]: () => ownershipChanges,
  [BANNERET_WORKSPACES_WS_METHODS.scratchOwnersRepair]: ({
    confirm,
  }: {
    readonly confirm?: string | undefined;
  }) =>
    Effect.flatMap(personSession, (person) =>
      person
        ? repairScratchOwners(confirm)
        : Effect.fail(repairError("Only a person can repair this, from the Hub or the t3 CLI.")),
    ),
});
