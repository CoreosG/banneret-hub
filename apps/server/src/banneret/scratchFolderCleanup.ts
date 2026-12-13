// oxlint-disable effecttsgo/node-builtin-import -- rmdir removes only an empty folder; Effect's remove cannot.
import * as NodeFSP from "node:fs/promises";
import type { OrchestrationV2AppThread } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import { ProjectService } from "../project/ProjectService.ts";

/**
 * The only files the Hub itself leaves in a No project folder: the temporary script a setup run
 * writes there (ProjectSetupScriptRunner), which an interrupted run can leave behind.
 */
const hubOwnedFile = /^\.t3-setup-[A-Za-z0-9]{8}\.nu$/;
/** How a No project folder is named: `<date>-<words>-<id part>` (ManagedProjectFolders). */
export const scratchFolderName = /^\d{4}-\d{2}-\d{2}-[a-z0-9-]+$/;
/** A folder younger than this may be claimed by a launch that has not recorded its thread yet. */
const sweepGraceMs = 60 * 60 * 1000;

export const threadFolderMark = (threadId: string) =>
  threadId
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .slice(-8);

class ScratchFolderKept extends Schema.TaggedError<ScratchFolderKept>()("ScratchFolderKept", {
  folder: Schema.String,
  cause: Schema.Defect(),
}) {}

// Cleanup never fails the delete or the start; only a shutdown stops it.
const warnOnFailure =
  (message: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterrupts(cause) ? Effect.interrupt : Effect.logWarning(message, cause),
      ),
    );

const scratchRoot = Effect.gen(function* () {
  const folders = yield* Effect.serviceOption(ManagedProjectFolders);
  return Option.isNone(folders)
    ? undefined
    : Option.getOrUndefined(yield* folders.value.scratchRoot);
});

/** A real folder directly in the scratch root, named like a No project folder. Links are refused. */
const isScratchFolder = Effect.fnUntraced(function* (folder: string, root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const name = path.basename(folder);
  if (path.dirname(folder) !== path.resolve(root) || !scratchFolderName.test(name)) return false;
  if ((yield* fs.lstat(folder)).type !== "Directory") return false;
  return (yield* fs.realPath(folder)) === path.join(yield* fs.realPath(root), name);
});

/** Folders that a thread still works in (archived ones included) or that a project owns. */
const inUse = Effect.fnUntraced(function* (folders: ReadonlyArray<string>) {
  const path = yield* Path.Path;
  const snapshot = yield* (yield* OrchestratorV2).getShellSnapshot();
  const used = new Set(
    [...snapshot.threads, ...snapshot.archivedThreads].flatMap((thread) =>
      thread.deletedAt === null && thread.worktreePath !== null
        ? [path.resolve(thread.worktreePath)]
        : [],
    ),
  );
  const projects = yield* ProjectService;
  for (const folder of folders)
    if (Option.isSome(yield* projects.getByWorkspaceRoot(folder))) used.add(folder);
  return used;
});

/** The folder's Hub-owned files, or null when it holds anything else. */
const hubOwnedEntries = Effect.fnUntraced(function* (folder: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const entries: string[] = [];
  for (const name of yield* fs.readDirectory(folder)) {
    const entry = path.join(folder, name);
    if (!hubOwnedFile.test(name) || (yield* fs.lstat(entry)).type !== "File") return null;
    entries.push(entry);
  }
  return entries;
});

// Removing the folder itself last and without recursion keeps any file written meanwhile.
const removeEmptied = Effect.fn("Banneret.removeEmptiedScratchFolder")(function* (
  folder: string,
  entries: ReadonlyArray<string>,
) {
  const fs = yield* FileSystem.FileSystem;
  for (const entry of entries) yield* fs.remove(entry);
  yield* Effect.tryPromise({
    try: () => NodeFSP.rmdir(folder),
    catch: (cause) => new ScratchFolderKept({ folder, cause }),
  });
  yield* Effect.logInfo("Removed the No project folder", { folder, files: entries.length });
});

/**
 * After a thread is deleted or leaves No project, given the folder it worked in until then: remove
 * its own No project folder when only Hub files are in it and no other thread or project uses it.
 */
export const cleanUpThreadScratchFolder = Effect.fn("Banneret.cleanUpThreadScratchFolder")(
  function* (thread: Pick<OrchestrationV2AppThread, "id" | "worktreePath">) {
    const path = yield* Path.Path;
    const root = yield* scratchRoot;
    if (root === undefined || thread.worktreePath === null) return;
    const folder = path.resolve(thread.worktreePath);
    if (!path.basename(folder).includes(threadFolderMark(thread.id))) return;
    if (!(yield* isScratchFolder(folder, root))) return;
    if ((yield* inUse([folder])).has(folder)) return;
    const entries = yield* hubOwnedEntries(folder);
    if (entries !== null) yield* removeEmptied(folder, entries);
  },
  warnOnFailure("Could not clean up a thread's old No project folder"),
);

/** Why the start sweep kept a folder in the scratch root. */
type SweepKept =
  | "not-a-scratch-folder"
  | "too-young"
  | "not-empty"
  | "unreadable"
  | "in-use"
  | "remove-failed";

/**
 * Once at start: remove empty No project folders that no thread works in, left by older deletes.
 * Each removal logs its folder and file count (always 0 here), and a summary counts what stayed.
 */
export const sweepOrphanedScratchFolders = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* scratchRoot;
  if (root === undefined || !(yield* fs.exists(root))) return;
  const now = yield* Clock.currentTimeMillis;
  const kept: Partial<Record<SweepKept, number>> = {};
  const keep = (reason: SweepKept) => {
    kept[reason] = (kept[reason] ?? 0) + 1;
  };
  const empty: string[] = [];
  for (const name of yield* fs.readDirectory(root)) {
    const folder = path.resolve(root, name);
    const verdict = yield* Effect.gen(function* () {
      if (!(yield* isScratchFolder(folder, root))) return "not-a-scratch-folder" as const;
      const modified = Option.getOrUndefined((yield* fs.stat(folder)).mtime);
      if (modified === undefined) return "unreadable" as const;
      if (now - modified.getTime() < sweepGraceMs) return "too-young" as const;
      return (yield* fs.readDirectory(folder)).length === 0 ? null : ("not-empty" as const);
    }).pipe(Effect.orElseSucceed(() => "unreadable" as const));
    if (verdict === null) empty.push(folder);
    else keep(verdict);
  }
  const used = empty.length === 0 ? new Set<string>() : yield* inUse(empty);
  let removed = 0;
  for (const folder of empty) {
    if (used.has(folder)) {
      keep("in-use");
      continue;
    }
    const done = yield* removeEmptied(folder, []).pipe(
      Effect.as(true),
      Effect.catchCause((cause) =>
        Cause.hasInterrupts(cause)
          ? Effect.interrupt
          : Effect.logWarning(`Could not remove the No project folder ${folder}`, cause).pipe(
              Effect.as(false),
            ),
      ),
    );
    if (done) removed++;
    else keep("remove-failed");
  }
  yield* Effect.logInfo("Swept No project folders", {
    root,
    removed,
    kept: Object.values(kept).reduce((sum, count) => sum + count, 0),
    keptBy: kept,
  });
}).pipe(warnOnFailure("Could not sweep No project folders"));
