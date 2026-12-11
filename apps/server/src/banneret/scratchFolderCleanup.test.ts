import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  ProjectId,
  ThreadId,
  type OrchestrationProjectShell,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import { OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { cleanUpThreadScratchFolder, sweepOrphanedScratchFolders } from "./scratchFolderCleanup.ts";

const scratch = ProjectId.make("scratch");
const DELETED_AT = DateTime.makeUnsafe("2026-12-01T10:00:00Z");
const NOW = Date.parse("2026-12-01T12:00:00Z");
/** Folder times in seconds, as utimes takes them. */
const OLD = Date.parse("2026-11-01T00:00:00Z") / 1000;
/** Half an hour before NOW: inside the grace period a launch may still be recording its thread. */
const RECENT = NOW / 1000 - 30 * 60;

/** A scratch root in a temporary folder, threads the test sets, and one project that owns a folder. */
const world = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const base = yield* fs.makeTempDirectoryScoped({ prefix: "scratch-cleanup-" });
  const root = path.join(base, "scratch");
  const outside = path.join(base, "outside");
  yield* fs.makeDirectory(root);
  yield* fs.makeDirectory(outside);
  const threads = new Map<string, OrchestrationV2ThreadShell>();
  const projectRoots = new Set<string>();
  const folder = (name: string) => path.join(root, name);
  const thread = (
    name: string,
    worktreePath: string | null,
    deleted = false,
  ): OrchestrationV2ThreadShell => {
    const shell = {
      ...liveThreadShell(ThreadId.make(name)),
      projectId: scratch,
      worktreePath,
      deletedAt: deleted ? DELETED_AT : null,
    };
    threads.set(name, shell);
    return shell;
  };
  const services = Layer.mergeAll(
    Layer.mock(ManagedProjectFolders)({
      scratchRoot: Effect.succeedSome(root),
      namedProjectsRoot: path.join(base, "projects"),
    }),
    Layer.mock(ProjectService)({
      getByWorkspaceRoot: (workspaceRoot) =>
        Effect.succeed(
          projectRoots.has(workspaceRoot)
            ? Option.some({ id: "promoted" } as unknown as OrchestrationProjectShell)
            : Option.none(),
        ) as never,
    }),
    Layer.mock(OrchestratorV2)({
      getShellSnapshot: () =>
        Effect.succeed({
          threads: [...threads.values()].filter((shell) => shell.deletedAt === null),
          archivedThreads: [],
        } as never),
    }),
  );
  const exists = (target: string) => fs.exists(target);
  // The deleted event carries the thread as it was, folder included.
  const deleted = (name: string) =>
    cleanUpThreadScratchFolder(threads.get(name)!).pipe(Effect.provide(services));
  const sweep = sweepOrphanedScratchFolders.pipe(Effect.provide(services));
  const make = Effect.fn(function* (name: string, modified = OLD) {
    yield* fs.makeDirectory(folder(name));
    yield* fs.utimes(folder(name), modified, modified);
    return folder(name);
  });
  return { fs, path, root, outside, folder, thread, projectRoots, exists, deleted, sweep, make };
});

it.layer(NodeServices.layer)("deleted thread's No project folder", (it) => {
  it.effect("an empty folder goes with its thread", () =>
    Effect.gen(function* () {
      const w = yield* world;
      const target = yield* w.make("2026-12-01-notes-deleted1");
      w.thread("deleted1", target, true);
      yield* w.deleted("deleted1");
      expect(yield* w.exists(target)).toBe(false);
    }).pipe(Effect.scoped),
  );

  it.effect("a folder holding only the Hub's own files goes too", () =>
    Effect.gen(function* () {
      const w = yield* world;
      const target = yield* w.make("2026-12-01-notes-deleted2");
      yield* w.fs.writeFileString(w.path.join(target, ".t3-setup-AbC12345.nu"), "rm it");
      w.thread("deleted2", target, true);
      yield* w.deleted("deleted2");
      expect(yield* w.exists(target)).toBe(false);
    }).pipe(Effect.scoped),
  );

  it.effect("a folder with a file of the person's or agent's stays", () =>
    Effect.gen(function* () {
      const w = yield* world;
      const target = yield* w.make("2026-12-01-notes-deleted3");
      yield* w.fs.writeFileString(w.path.join(target, ".t3-setup-AbC12345.nu"), "rm it");
      yield* w.fs.writeFileString(w.path.join(target, "notes.md"), "keep me");
      w.thread("deleted3", target, true);
      yield* w.deleted("deleted3");
      expect(yield* w.exists(w.path.join(target, "notes.md"))).toBe(true);
      expect(yield* w.exists(w.path.join(target, ".t3-setup-AbC12345.nu"))).toBe(true);
    }).pipe(Effect.scoped),
  );

  // Needs permission to create symlinks (Windows: Developer Mode).
  it.effect.skipIf(!symlinksSupported)(
    "a folder that is a link is refused, and its target is never touched",
    () =>
      Effect.gen(function* () {
        const w = yield* world;
        const target = w.path.join(w.outside, "elsewhere");
        yield* w.fs.makeDirectory(target);
        const link = w.folder("2026-12-01-notes-deleted4");
        yield* w.fs.symlink(target, link);
        w.thread("deleted4", link, true);
        yield* w.deleted("deleted4");
        expect(yield* w.exists(link)).toBe(true);
        expect(yield* w.exists(target)).toBe(true);
      }).pipe(Effect.scoped),
  );

  it.effect("a folder another live thread works in stays, and so does every other folder", () =>
    Effect.gen(function* () {
      const w = yield* world;
      const shared = yield* w.make("2026-12-01-notes-deleted5");
      w.thread("deleted5", shared, true);
      w.thread("fork-of-5", shared);
      const other = yield* w.make("2026-12-01-other-livethr6");
      w.thread("livethr6", other);
      yield* w.deleted("deleted5");
      expect(yield* w.exists(shared)).toBe(true);
      expect(yield* w.exists(other)).toBe(true);
    }).pipe(Effect.scoped),
  );

  it.effect("only the thread's own folder in the scratch root is ever considered", () =>
    Effect.gen(function* () {
      const w = yield* world;
      // Named for another thread, outside the root, or a promoted project's folder: all stay.
      const foreign = yield* w.make("2026-12-01-notes-someone");
      w.thread("deleted7", foreign, true);
      const away = w.path.join(w.outside, "2026-12-01-notes-deleted8");
      yield* w.fs.makeDirectory(away);
      w.thread("deleted8", away, true);
      const promoted = yield* w.make("2026-12-01-notes-deleted9");
      w.projectRoots.add(promoted);
      w.thread("deleted9", promoted, true);
      yield* Effect.forEach(["deleted7", "deleted8", "deleted9"], w.deleted);
      for (const kept of [foreign, away, promoted]) expect(yield* w.exists(kept)).toBe(true);
    }).pipe(Effect.scoped),
  );

  it.effect("a cleanup that cannot read the folder logs and lets the delete finish", () =>
    Effect.gen(function* () {
      const w = yield* world;
      w.thread("deleted10", w.folder("2026-12-01-notes-deleted10"), true);
      yield* w.deleted("deleted10");
    }).pipe(Effect.scoped),
  );
});

it.layer(NodeServices.layer)("sweep of orphaned No project folders at start", (it) => {
  // Needs permission to create symlinks (Windows: Developer Mode).
  it.effect.skipIf(!symlinksSupported)(
    "removes only old, empty folders that no live thread works in",
    () =>
      Effect.gen(function* () {
        const w = yield* world;
        yield* TestClock.setTime(NOW);
        const orphan = yield* w.make("2026-11-01-old-orphan01");
        const withFile = yield* w.make("2026-11-01-old-orphan02");
        yield* w.fs.writeFileString(w.path.join(withFile, "notes.md"), "keep me");
        const hubFileOnly = yield* w.make("2026-11-01-old-orphan03");
        yield* w.fs.writeFileString(w.path.join(hubFileOnly, ".t3-setup-AbC12345.nu"), "rm it");
        // Writing a file bumps the folder's time; they stay because they hold files, not for age.
        for (const old of [withFile, hubFileOnly]) yield* w.fs.utimes(old, OLD, OLD);
        const young = yield* w.make("2026-12-01-new-orphan04", RECENT);
        const live = yield* w.make("2026-11-01-old-livethr5");
        w.thread("livethr5", live);
        const unnamed = yield* w.make("my-own-folder");
        const target = w.path.join(w.outside, "elsewhere");
        yield* w.fs.makeDirectory(target);
        const link = w.folder("2026-11-01-old-orphan06");
        yield* w.fs.symlink(target, link);
        const logs: Array<ReadonlyArray<unknown>> = [];
        const logger = Logger.make<unknown, void>(({ message }) => {
          logs.push(message as ReadonlyArray<unknown>);
        });
        yield* w.sweep.pipe(Effect.provide(Logger.layer([logger], { mergeWithExisting: false })));
        expect(yield* w.exists(orphan)).toBe(false);
        for (const kept of [withFile, hubFileOnly, young, live, unnamed, link, target])
          expect(yield* w.exists(kept)).toBe(true);
        // An audit can tell from the log alone that nothing with content was removed.
        expect(logs).toEqual([
          ["Removed the No project folder", { folder: orphan, files: 0 }],
          [
            "Swept No project folders",
            {
              root: w.root,
              removed: 1,
              kept: 6,
              keptBy: { "not-empty": 2, "too-young": 1, "in-use": 1, "not-a-scratch-folder": 2 },
            },
          ],
        ]);
      }).pipe(Effect.scoped),
  );
});
