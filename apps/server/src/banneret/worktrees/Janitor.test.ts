// oxlint-disable effecttsgo/node-builtin-import -- builds expected paths the way the OS writes them.
import * as NodePath from "node:path";
import { describe, expect, it } from "@effect/vitest";
import type { GitCommandError, KeptWorktreeAction } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import type { PlatformError } from "effect/PlatformError";
import * as Effect from "effect/Effect";
import * as Logger from "effect/Logger";
import type * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";

import { logRemovals } from "./Janitor.ts";
import {
  ago,
  daysAgo,
  janitorWorld,
  processIn,
  stopProcess,
  threadShell,
  worktreeTestLayer,
} from "./janitor.testkit.ts";

const isWindows = HostProcess.Platform.defaultValue() === "win32";
type World = Effect.Success<ReturnType<typeof janitorWorld>>;
const run = <A, E>(
  effect: Effect.Effect<A, E, Layer.Success<typeof worktreeTestLayer> | Scope.Scope>,
) => effect.pipe(Effect.scoped, Effect.provide(worktreeTestLayer));

/** A path as it reads inside JSON text, where a Windows separator is escaped. */
const inJson = (path: string) => JSON.stringify(path).slice(1, -1);

/** Where Archive and Delete move a worktree while they work on it. */
const aside = (world: World) => `${world.worktree}.banneret-removing`;

const onlyItem = Effect.fnUntraced(function* (world: World) {
  const items = yield* world.janitor.needs;
  expect(items).toHaveLength(1);
  return items[0]!;
});

const act = Effect.fnUntraced(function* (world: World, action: KeptWorktreeAction) {
  const item = yield* onlyItem(world);
  return yield* world.janitor.resolve({
    path: item.path,
    fingerprint: item.fingerprint,
    action,
  });
});

const pullRequest = (state: "closed" | "merged", headSha: string) => ({
  number: 7,
  title: "Fix the upload",
  url: "https://example.test/pull/7",
  baseRef: "main",
  headRef: "feature",
  headSha,
  state,
  repositoryKey: null,
  updatedAt: null,
});

/** Every file of a checkout, by relative path. */
const files = Effect.fnUntraced(function* (world: World, root: string) {
  const listed = yield* world.command(root, [
    "ls-files",
    "--cached",
    "--others",
    "--exclude-standard",
    "-z",
  ]);
  const result: Record<string, string> = {};
  for (const file of listed.split("\0").filter(Boolean).toSorted()) {
    if (!(yield* world.fs.exists(`${root}/${file}`))) continue;
    result[file] = Buffer.from(yield* world.fs.readFile(`${root}/${file}`)).toString("base64");
  }
  return result;
});

/** A fresh clone at the commit named in the patch's file name. */
const cloneAtBase = Effect.fnUntraced(function* (world: World, patch: string) {
  const clone = yield* world.temporary("janitor-restore-");
  yield* world.command(clone, ["clone", world.origin, "."]);
  yield* world.command(clone, ["config", "user.email", "restore@example.test"]);
  yield* world.command(clone, ["config", "user.name", "Restore"]);
  const base = /-on-([0-9a-f]{12})\.patch$/.exec(patch)![1]!;
  yield* world.command(clone, ["checkout", "--detach", base]);
  return clone;
});

it.live("reports free space and counts default, current and previous worktree folders", () =>
  run(
    Effect.gen(function* () {
      const world = yield* janitorWorld();
      const current = yield* world.temporary("current-");
      const previous = yield* world.temporary("previous-");
      const payload = new Uint8Array(1 << 20).fill(1);
      for (const folder of [world.worktree, current, previous]) {
        yield* world.fs.writeFile(NodePath.join(folder, "data"), payload);
      }
      world.setSettings({
        ...world.settings(),
        worktreesDirectory: current,
        previousWorktreesDirectories: [previous, world.worktree],
      });

      const usage = yield* world.janitor.disk.pipe(
        Effect.repeat({
          until: (reading) => !reading.measuring,
          // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- the real filesystem walk exposes only a measuring flag, just as in Machines.
          schedule: Schedule.spaced("50 millis"),
        }),
      );
      expect(usage.freeBytes).toBeGreaterThan(0);
      // Include Git metadata, but never count the nested worktree twice.
      expect(usage.worktreesBytes).toBeGreaterThanOrEqual(3 << 20);
      expect(usage.worktreesBytes).toBeLessThan(4 << 20);
    }),
  ),
);

describe("automatic cleanup never removes unsaved work", () => {
  it.live("removes a clean, pushed worktree idle for 8 days", () =>
    run(
      Effect.gen(function* () {
        const world = yield* janitorWorld();
        expect(yield* world.sweep).toMatchObject({
          outcome: "removed",
          reason: "Inactive for 8 days",
        });
        expect(yield* world.fs.exists(world.worktree)).toBe(false);
        expect(world.forcedRemovals()).toEqual([]);
      }),
    ),
  );

  it.live("removes ignored build output with a clean, pushed worktree", () =>
    run(
      Effect.gen(function* () {
        const world = yield* janitorWorld();
        yield* world.fs.makeDirectory(`${world.worktree}/dist`);
        yield* world.fs.writeFileString(`${world.worktree}/dist/app.js`, "built\n");
        expect(yield* world.sweep).toMatchObject({ outcome: "removed" });
      }),
    ),
  );

  it.live("keeps one local-only commit with no edits, whatever its age", () =>
    run(
      Effect.gen(function* () {
        const world = yield* janitorWorld();
        yield* world.commit("local.txt", "only here\n");
        world.setThreads([threadShell({ worktreePath: world.worktree }, 3000)]);
        expect(yield* world.sweep).toMatchObject({
          outcome: "kept",
          reason: "Has commits that no remote-tracking ref holds",
        });
        expect(yield* world.fs.exists(`${world.worktree}/local.txt`)).toBe(true);
      }),
    ),
  );

  it.live("removes a never-pushed branch whose commits the remote already holds", () =>
    run(
      Effect.gen(function* () {
        const world = yield* janitorWorld({ pushed: false });
        // Its commits are main's, which the remote holds: removing it loses nothing.
        expect(yield* world.sweep).toMatchObject({ outcome: "removed" });
      }),
    ),
  );

  it.live("keeps a worktree with an edited tracked file", () =>
    run(
      Effect.gen(function* () {
        const world = yield* janitorWorld();
        yield* world.fs.writeFileString(`${world.worktree}/tracked.txt`, "edited\n");
        expect(yield* world.sweep).toMatchObject({ outcome: "kept" });
        expect(yield* world.fs.readFileString(`${world.worktree}/tracked.txt`)).toBe("edited\n");
        expect(world.forcedRemovals()).toEqual([]);
      }),
    ),
  );

  it.live.each(["uncommitted-changes", "tracked-changes", "any-local-files"] as const)(
    "keeps an untracked file when Keep worktrees with local changes is %s",
    (worktreeKeepWhen) =>
      run(
        Effect.gen(function* () {
          const world = yield* janitorWorld();
          world.setSettings({
            ...world.settings(),
            storageCleanup: { ...world.settings().storageCleanup, worktreeKeepWhen },
          });
          yield* world.fs.writeFileString(`${world.worktree}/notes.txt`, "irreplaceable\n");
          expect(yield* world.sweep).toMatchObject({ outcome: "kept" });
          expect(yield* world.fs.readFileString(`${world.worktree}/notes.txt`)).toBe(
            "irreplaceable\n",
          );
          expect(world.gitCommands.filter((args) => args[0] === "clean")).toEqual([]);
        }),
      ),
  );

  it.live("keeps a worktree Git's config would show as clean despite an untracked file", () =>
    run(
      Effect.gen(function* () {
        const world = yield* janitorWorld();
        yield* world.command(world.repo, ["config", "status.showUntrackedFiles", "no"]);
        yield* world.fs.writeFileString(`${world.worktree}/notes.txt`, "irreplaceable\n");
        expect(yield* world.sweep).toMatchObject({ outcome: "kept" });
        expect(yield* world.fs.exists(`${world.worktree}/notes.txt`)).toBe(true);
      }),
    ),
  );

  it.live("keeps a squash-merged worktree whose remote branch is gone", () =>
    run(
      Effect.gen(function* () {
        const world = yield* janitorWorld();
        yield* world.commit("change.txt", "change\n");
        yield* world.command(world.worktree, ["push", "origin", "feature"]);
        const head = (yield* world.command(world.worktree, ["rev-parse", "HEAD"])).trim();
        yield* world.command(world.repo, ["push", "origin", "--delete", "feature"]);
        world.setPullRequests({ feature: pullRequest("merged", head) });
        expect(yield* world.sweep).toMatchObject({
          outcome: "kept",
          reason: "Has commits that no remote-tracking ref holds",
        });
      }),
    ),
  );

  /** A thread its pull request settled, with the feature branch pushed. */
  const settledWithPushedWork = Effect.fnUntraced(function* (
    world: World,
    state: "closed" | "merged",
    idleDays = 8,
  ) {
    yield* world.commit("change.txt", "the change\n");
    yield* world.command(world.worktree, ["push", "origin", "feature"]);
    const head = (yield* world.command(world.worktree, ["rev-parse", "HEAD"])).trim();
    world.setPullRequests({ feature: pullRequest(state, head) });
    // ThreadSettlementService settles a thread when its pull request closes or merges.
    const settledAt = ago(120_000);
    world.setThreads([
      threadShell({ worktreePath: world.worktree, settledAt, updatedAt: settledAt }, idleDays),
    ]);
    return head;
  });

  it.live("removes the clean worktree of a pull request closed without merging", () =>
    run(
      Effect.gen(function* () {
        const world = yield* janitorWorld();
        const head = yield* settledWithPushedWork(world, "closed", 1);
        expect(yield* world.janitor.needs).toEqual([]);
        expect(yield* world.sweep).toMatchObject({
          outcome: "removed",
          reason: "Settled for 0 days",
        });
        expect(yield* world.fs.exists(world.worktree)).toBe(false);
        // The work stays on the branch, here and on the remote.
        expect((yield* world.command(world.repo, ["rev-parse", "feature"])).trim()).toBe(head);
        expect(yield* world.command(world.repo, ["ls-remote", "origin", "feature"])).toContain(
          head,
        );
      }),
    ),
  );

  it.live("removes the worktree of a settled thread whose commits are on the default branch", () =>
    run(
      Effect.gen(function* () {
        const world = yield* janitorWorld();
        const head = yield* settledWithPushedWork(world, "merged", 1);
        yield* world.command(world.worktree, ["push", "origin", "feature:main"]);
        expect(yield* world.sweep).toMatchObject({
          outcome: "removed",
          reason: "Settled for 0 days",
        });
        // The branch keeps its commits.
        expect((yield* world.command(world.repo, ["rev-parse", "feature"])).trim()).toBe(head);
      }),
    ),
  );

  it.live("keeps a deleted thread's worktree that holds uncommitted work", () =>
    run(
      Effect.gen(function* () {
        const world = yield* janitorWorld();
        yield* world.fs.writeFileString(`${world.worktree}/notes.txt`, "irreplaceable\n");
        world.setThreads([]);
        world.setDeletedThreads([
          threadShell({
            worktreePath: world.worktree,
            deletedAt: daysAgo(9),
          }),
        ]);
        expect(yield* world.sweep).toMatchObject({ outcome: "kept" });
        expect(yield* world.fs.exists(`${world.worktree}/notes.txt`)).toBe(true);
        expect(yield* onlyItem(world)).toMatchObject({ idleDays: 9 });
      }),
    ),
  );

  // Windows: chmod cannot stop a delete; openFiles.windows.test.ts stops one with an open file.
  it.live.skipIf(isWindows)("puts tracked files back when a removal stops half way", () =>
    run(
      Effect.gen(function* () {
        const world = yield* janitorWorld();
        const sealed = `${world.worktree}/dist/sealed`;
        yield* world.fs.makeDirectory(sealed, { recursive: true });
        yield* world.fs.writeFileString(`${sealed}/app.js`, "built\n");
        yield* Effect.addFinalizer(() => world.fs.chmod(sealed, 0o700).pipe(Effect.ignore));
        yield* world.fs.chmod(sealed, 0o500);
        expect(yield* world.sweep).toMatchObject({ outcome: "failed" });
        expect(yield* world.fs.readFileString(`${world.worktree}/tracked.txt`)).toBe("original\n");
        expect(yield* world.command(world.worktree, ["status", "--porcelain"])).toBe("");
        yield* world.fs.chmod(sealed, 0o700);
        expect(yield* world.sweep).toMatchObject({ outcome: "removed" });
      }),
    ),
  );

  it.live.skipIf(isWindows)("puts tracked files back when Delete stops half way", () =>
    run(
      Effect.gen(function* () {
        const world = yield* janitorWorld();
        yield* world.fs.writeFileString(`${world.worktree}/notes.txt`, "irreplaceable\n");
        yield* world.fs.makeDirectory(`${world.worktree}/dist/sealed`, { recursive: true });
        yield* world.fs.writeFileString(`${world.worktree}/dist/sealed/app.js`, "built\n");
        // Delete works on the worktree moved aside, so the folder may be at either path.
        const seal = (mode: number) =>
          Effect.forEach([world.worktree, aside(world)], (root) =>
            world.fs.chmod(`${root}/dist/sealed`, mode).pipe(Effect.ignore),
          );
        yield* Effect.addFinalizer(() => seal(0o700));
        yield* seal(0o500);
        const error = yield* act(world, "delete").pipe(Effect.flip);
        expect((error as Error).message).toMatch(/could not be removed.*patch is saved/s);
        expect(yield* world.fs.readFileString(`${world.worktree}/tracked.txt`)).toBe("original\n");
        // Only the saved untracked file is gone.
        expect(yield* world.command(world.worktree, ["status", "--porcelain"])).toBe("");
        yield* seal(0o700);
        expect(yield* world.sweep).toMatchObject({ outcome: "removed" });
      }),
    ),
  );

  // Windows: the process check is opt-in (BANNERET_WINDOWS_PROCESS_CHECK); processes.test.ts covers it.
  it.live.skipIf(isWindows)(
    "keeps a worktree with a running process inside it, then removes it once gone",
    () =>
      run(
        Effect.gen(function* () {
          const world = yield* janitorWorld();
          // Ignored files do not make the tree dirty, so only the process holds it.
          yield* world.fs.makeDirectory(`${world.worktree}/dist`);
          const child = yield* processIn(`${world.worktree}/dist`);
          const kept = yield* world.sweep;
          expect(kept).toMatchObject({ outcome: "kept" });
          expect(kept!.reason).toMatch(/^A running process is inside it \(sleep, pid \d+\)$/);
          expect(yield* world.fs.exists(world.worktree)).toBe(true);
          yield* stopProcess(child);
          expect(yield* world.sweep).toMatchObject({ outcome: "removed" });
        }),
      ),
  );
});

describe("Needs you items for kept worktrees", () => {
  it.live("asks only after the idle period, and only about unsaved work", () =>
    run(
      Effect.gen(function* () {
        const world = yield* janitorWorld();
        expect(yield* world.janitor.needs).toEqual([]);
        yield* world.commit("local.txt", "only here\n");
        world.setThreads([threadShell({ worktreePath: world.worktree }, 6)]);
        expect(yield* world.janitor.needs).toEqual([]);
        world.setThreads([threadShell({ worktreePath: world.worktree }, 8)]);
        expect(yield* onlyItem(world)).toMatchObject({
          path: world.worktree,
          threadTitle: "Fix the upload",
          branch: "feature",
          reason: "Has commits that no remote-tracking ref holds",
          idleDays: 8,
        });
        // No idle rule, no item.
        world.setSettings({
          ...world.settings(),
          storageCleanup: { ...world.settings().storageCleanup, worktreeAfterDays: null },
        });
        expect(yield* world.janitor.needs).toEqual([]);
      }),
    ),
  );

  it.live("stays quiet after Keep until the worktree changes, across a restart", () =>
    run(
      Effect.gen(function* () {
        const world = yield* janitorWorld();
        yield* world.fs.writeFileString(`${world.worktree}/notes.txt`, "one\n");
        expect(yield* act(world, "keep")).toEqual({ archivePath: null, deletedBranch: null });
        expect(yield* world.janitor.needs).toEqual([]);
        const saved = yield* world.fs.readFileString(
          `${world.config.stateDir}/banneret/worktree-janitor.json`,
        );
        expect(saved).toContain(inJson(world.worktree));
        // The same untracked file, edited: Git's status reads the same, the worktree does not.
        yield* world.fs.writeFileString(`${world.worktree}/notes.txt`, "one and two\n");
        expect(yield* world.janitor.needs).toHaveLength(1);
      }),
    ),
  );

  it.live("refuses an action on a worktree that changed after its owner saw it", () =>
    run(
      Effect.gen(function* () {
        const world = yield* janitorWorld();
        yield* world.fs.writeFileString(`${world.worktree}/notes.txt`, "one\n");
        const item = yield* onlyItem(world);
        yield* world.fs.writeFileString(`${world.worktree}/more.txt`, "two\n");
        const error = yield* world.janitor
          .resolve({ path: item.path, fingerprint: item.fingerprint, action: "delete" })
          .pipe(Effect.flip);
        expect(error.message).toBe("The worktree changed. Look at it again before deciding.");
        expect(yield* world.fs.exists(`${world.worktree}/notes.txt`)).toBe(true);
      }),
    ),
  );

  it.live("acts only on a worktree it is asking about", () =>
    run(
      Effect.gen(function* () {
        const world = yield* janitorWorld();
        const error = yield* world.janitor
          .resolve({ path: world.repo, fingerprint: "x", action: "delete" })
          .pipe(Effect.flip);
        expect(error.message).toBe("This worktree no longer waits for a decision.");
        expect(yield* world.fs.exists(`${world.repo}/tracked.txt`)).toBe(true);
      }),
    ),
  );
});

describe("Archive patch and Delete", () => {
  /** Two unpushed commits, plus staged, unstaged, untracked and binary changes. */
  const makeWork = Effect.fnUntraced(function* (world: World) {
    yield* world.commit("first.txt", "first\n", "first local commit");
    yield* world.commit("tracked.txt", "committed\n", "second local commit");
    yield* world.fs.writeFileString(`${world.worktree}/staged.txt`, "staged version\n");
    yield* world.command(world.worktree, ["add", "staged.txt"]);
    yield* world.fs.writeFileString(`${world.worktree}/staged.txt`, "working version\n");
    yield* world.fs.writeFileString(`${world.worktree}/tracked.txt`, "uncommitted\n");
    yield* world.fs.writeFile(
      `${world.worktree}/image one.bin`,
      new Uint8Array([0, 255, 1, 254, 13, 10, 0]),
    );
    yield* world.fs.writeFileString(`${world.worktree}/latin1.txt`, "plain\r\nwindows\r\n");
    yield* world.fs.writeFileString(`${world.worktree}/.env`, "ignored\n");
    return yield* files(world, world.worktree);
  });

  it.live("saves a patch that git am restores, removes the worktree and keeps the branch", () =>
    run(
      Effect.gen(function* () {
        const world = yield* janitorWorld();
        yield* world.command(world.worktree, ["commit", "--allow-empty", "-m", "CI marker"]);
        const before = yield* makeWork(world);
        const head = (yield* world.command(world.worktree, ["rev-parse", "HEAD"])).trim();
        const { archivePath, deletedBranch } = yield* act(world, "archive");
        expect(deletedBranch).toBeNull();
        expect(NodePath.dirname(archivePath!)).toBe(
          NodePath.join(world.config.baseDir, "archive", "worktrees"),
        );
        expect(yield* world.fs.exists(world.worktree)).toBe(false);
        expect((yield* world.command(world.repo, ["rev-parse", "feature"])).trim()).toBe(head);
        expect(world.forcedRemovals()).toEqual([]);

        const clone = yield* cloneAtBase(world, archivePath!);
        yield* world.command(clone, ["am", "--keep-cr", "--empty=keep", archivePath!]);
        expect(yield* files(world, clone)).toEqual(before);
        expect(
          (yield* world.command(clone, ["log", "--format=%s", "-5"])).trim().split("\n"),
        ).toEqual([
          "Uncommitted changes saved by Banneret Hub",
          "Staged changes saved by Banneret Hub",
          "second local commit",
          "first local commit",
          "CI marker",
        ]);
        expect(yield* world.janitor.needs).toEqual([]);
      }),
    ),
  );

  it.live("saves a patch that git apply restores", () =>
    run(
      Effect.gen(function* () {
        const world = yield* janitorWorld();
        const before = yield* makeWork(world);
        const { archivePath } = yield* act(world, "archive");
        const clone = yield* cloneAtBase(world, archivePath!);
        yield* world.command(clone, ["apply", "--whitespace=nowarn", archivePath!]);
        expect(yield* files(world, clone)).toEqual(before);
      }),
    ),
  );

  const makeMerge = Effect.fnUntraced(function* (world: World) {
    yield* world.command(world.worktree, ["checkout", "-b", "side"]);
    yield* world.commit("side.txt", "side\n");
    yield* world.command(world.worktree, ["checkout", "feature"]);
    yield* world.commit("main-line.txt", "main line\n");
    yield* world.command(world.worktree, ["merge", "--no-ff", "-m", "merge side", "side"]);
  });

  it.live("saves unpushed merge commits as one commit with the same files", () =>
    run(
      Effect.gen(function* () {
        const world = yield* janitorWorld();
        yield* makeMerge(world);
        const before = yield* files(world, world.worktree);
        const { archivePath } = yield* act(world, "archive");
        const clone = yield* cloneAtBase(world, archivePath!);
        yield* world.command(clone, ["am", archivePath!]);
        expect(yield* files(world, clone)).toEqual(before);
      }),
    ),
  );

  it.live.each(["archive", "delete"] as const)(
    "%s preserves staged and unstaged versions after an unpushed merge",
    (action) =>
      run(
        Effect.gen(function* () {
          const world = yield* janitorWorld();
          yield* makeMerge(world);
          const committed = (yield* world.command(world.worktree, [
            "rev-parse",
            "HEAD^{tree}",
          ])).trim();
          const path = NodePath.join(world.worktree, "tracked.txt");
          yield* world.fs.writeFileString(path, "staged only\n");
          yield* world.command(world.worktree, ["add", "tracked.txt"]);
          const staged = (yield* world.command(world.worktree, ["write-tree"])).trim();
          // A file can look unchanged on disk while the index holds the only copy of an edit.
          yield* world.fs.writeFileString(
            path,
            action === "delete" ? "original\n" : "working version\n",
          );
          const before = yield* files(world, world.worktree);
          const { archivePath } = yield* act(world, action);
          const clone = yield* cloneAtBase(world, archivePath!);
          yield* world.command(clone, ["am", "--keep-cr", archivePath!]);
          expect(yield* files(world, clone)).toEqual(before);
          expect((yield* world.command(clone, ["rev-parse", "HEAD~2^{tree}"])).trim()).toBe(
            committed,
          );
          expect((yield* world.command(clone, ["rev-parse", "HEAD~1^{tree}"])).trim()).toBe(staged);
        }),
      ),
  );

  it.live("Delete also removes a branch that was never pushed, keeping a patch", () =>
    run(
      Effect.gen(function* () {
        const world = yield* janitorWorld({ pushed: false });
        yield* world.commit("local.txt", "only here\n");
        const { archivePath, deletedBranch } = yield* act(world, "delete");
        expect(deletedBranch).toBe("feature");
        expect(yield* world.fs.exists(world.worktree)).toBe(false);
        expect((yield* world.command(world.repo, ["branch", "--list", "feature"])).trim()).toBe("");
        const clone = yield* cloneAtBase(world, archivePath!);
        yield* world.command(clone, ["am", archivePath!]);
        expect(yield* world.fs.readFileString(`${clone}/local.txt`)).toBe("only here\n");
      }),
    ),
  );

  it.live("Delete keeps a branch that has a copy on a remote", () =>
    run(
      Effect.gen(function* () {
        const world = yield* janitorWorld();
        yield* world.commit("local.txt", "only here\n");
        expect((yield* act(world, "delete")).deletedBranch).toBeNull();
        expect(yield* world.fs.exists(world.worktree)).toBe(false);
        expect((yield* world.command(world.repo, ["branch", "--list", "feature"])).trim()).toBe(
          "feature",
        );
      }),
    ),
  );

  const refusals: ReadonlyArray<{
    readonly name: string;
    readonly reason: RegExp;
    readonly arrange: (
      world: World,
    ) => Effect.Effect<unknown, GitCommandError | PlatformError, Scope.Scope>;
  }> = [
    // Windows: the process check is opt-in (BANNERET_WINDOWS_PROCESS_CHECK).
    ...(isWindows
      ? []
      : [
          {
            name: "a running process is inside it",
            reason: /a running process is inside it \(sleep, pid \d+\)/,
            arrange: (world: World) => processIn(world.worktree),
          },
        ]),
    {
      name: "a terminal is open in it",
      reason: /A terminal is open in it\./,
      arrange: (world) =>
        Effect.sync(() =>
          world.setTerminals([
            {
              threadId: "thread-9",
              terminalId: "term-1",
              cwd: `${world.worktree}/dist`,
              worktreePath: null,
              status: "running",
              pid: null,
              exitCode: null,
              exitSignal: null,
              hasRunningSubprocess: false,
              label: "zsh",
              updatedAt: "2026-06-01T12:00:00.000Z",
            },
          ]),
        ),
    },
    {
      name: "a provider session is open in it",
      reason: /A provider session is still open in it\./,
      arrange: (world) => Effect.sync(() => world.setLiveSessionCwd(world.worktree)),
    },
    {
      name: "a merge is in progress",
      reason: /A merge, rebase or bisect is in progress/,
      arrange: (world) =>
        Effect.gen(function* () {
          const admin = (yield* world.command(world.worktree, [
            "rev-parse",
            "--absolute-git-dir",
          ])).trim();
          yield* world.fs.writeFileString(
            `${admin}/MERGE_HEAD`,
            yield* world.command(world.worktree, ["rev-parse", "HEAD"]),
          );
        }),
    },
    {
      name: "it holds an ignored Git repository",
      reason: /It holds another Git repository/,
      arrange: (world) =>
        Effect.gen(function* () {
          yield* world.fs.makeDirectory(`${world.worktree}/dist/nested`, { recursive: true });
          yield* world.command(`${world.worktree}/dist/nested`, ["init"]);
        }),
    },
    {
      name: "Git is told to ignore a file's edits",
      reason: /Git is told to ignore changes to tracked\.txt/,
      arrange: (world) =>
        Effect.gen(function* () {
          yield* world.command(world.worktree, [
            "update-index",
            "--assume-unchanged",
            "tracked.txt",
          ]);
          yield* world.fs.writeFileString(`${world.worktree}/tracked.txt`, "hidden edit\n");
        }),
    },
    {
      name: "the worktree is locked",
      reason: /The worktree is locked\./,
      arrange: (world) => world.command(world.repo, ["worktree", "lock", world.worktree]),
    },
  ];

  it.live.each(refusals)("removes nothing while $name", ({ reason, arrange }) =>
    run(
      Effect.gen(function* () {
        const world = yield* janitorWorld();
        yield* world.fs.writeFileString(`${world.worktree}/notes.txt`, "irreplaceable\n");
        yield* arrange(world);
        for (const action of ["archive", "delete"] as const) {
          const error = yield* act(world, action).pipe(Effect.flip);
          expect((error as Error).message).toMatch(reason);
        }
        expect(yield* world.fs.readFileString(`${world.worktree}/notes.txt`)).toBe(
          "irreplaceable\n",
        );
        expect((yield* world.command(world.repo, ["branch", "--list", "feature"])).trim()).toMatch(
          /feature/,
        );
        expect(yield* world.fs.exists(aside(world))).toBe(false);
        expect(world.forcedRemovals()).toEqual([]);
      }),
    ),
  );

  it.live("does not ask about, or act on, a worktree whose thread is running", () =>
    run(
      Effect.gen(function* () {
        const world = yield* janitorWorld();
        yield* world.fs.writeFileString(`${world.worktree}/notes.txt`, "irreplaceable\n");
        const item = yield* onlyItem(world);
        world.setThreads([threadShell({ worktreePath: world.worktree, status: "running" })]);
        const error = yield* world.janitor
          .resolve({ path: item.path, fingerprint: item.fingerprint, action: "delete" })
          .pipe(Effect.flip);
        expect(error.message).toBe("This worktree no longer waits for a decision.");
        expect(yield* world.fs.exists(`${world.worktree}/notes.txt`)).toBe(true);
      }),
    ),
  );

  it.live("leaves the worktree when an edit arrives while the patch is saved", () =>
    run(
      Effect.gen(function* () {
        const world = yield* janitorWorld();
        yield* world.fs.writeFileString(`${world.worktree}/notes.txt`, "first\n");
        // Written by something already inside the folder, which moved with it.
        world.setBeforeCommand((args) =>
          args.includes("mailsplit")
            ? world.fs.writeFileString(`${aside(world)}/late.txt`, "late\n").pipe(Effect.orDie)
            : Effect.void,
        );
        const error = yield* act(world, "archive").pipe(Effect.flip);
        expect((error as Error).message).toMatch(
          /Nothing was removed\. The worktree changed.*The patch is saved at /,
        );
        expect(yield* world.fs.readFileString(`${world.worktree}/late.txt`)).toBe("late\n");
        expect(yield* world.fs.readFileString(`${world.worktree}/notes.txt`)).toBe("first\n");
      }),
    ),
  );

  it.live.each(["tracked.txt", "notes.txt"])(
    "keeps an edit to %s made after the last check, before anything is discarded",
    (file) =>
      run(
        Effect.gen(function* () {
          const world = yield* janitorWorld();
          yield* world.fs.writeFileString(`${world.worktree}/notes.txt`, "saved\n");
          let edited = false;
          world.setBeforeCommand((args) =>
            args.includes("--others") && !args.includes("--ignored") && !edited
              ? Effect.suspend(() => {
                  edited = true;
                  return world.fs
                    .writeFileString(`${aside(world)}/${file}`, "late edit\n")
                    .pipe(Effect.orDie);
                })
              : Effect.void,
          );
          const error = yield* act(world, "delete").pipe(Effect.flip);
          expect((error as Error).message).toMatch(
            /A file changed while the patch was saved\..*The patch is saved at /,
          );
          expect(yield* world.fs.readFileString(`${world.worktree}/${file}`)).toBe("late edit\n");
          expect(world.forcedRemovals()).toEqual([]);
        }),
      ),
  );

  // Windows: chmod cannot stop a file in a folder from being deleted.
  it.live.skipIf(isWindows)("says where the patch is when a saved file cannot be deleted", () =>
    run(
      Effect.gen(function* () {
        const world = yield* janitorWorld();
        const folder = `${world.worktree}/sealed`;
        yield* world.fs.makeDirectory(folder);
        yield* world.fs.writeFileString(`${folder}/notes.txt`, "work\n");
        yield* Effect.addFinalizer(() => world.fs.chmod(folder, 0o700).pipe(Effect.ignore));
        yield* world.fs.chmod(folder, 0o500);
        const error = yield* act(world, "archive").pipe(Effect.flip);
        expect((error as Error).message).toMatch(
          /The worktree could not be removed: .*EACCES.*The patch is saved at .*\.patch\./,
        );
        expect(yield* world.fs.readFileString(`${folder}/notes.txt`)).toBe("work\n");
      }),
    ),
  );

  it.live("does not ask about, or act on, a clean worktree whose commits a remote holds", () =>
    run(
      Effect.gen(function* () {
        const world = yield* janitorWorld();
        yield* world.commit("change.txt", "pushed\n");
        yield* world.command(world.worktree, ["push", "origin", "feature"]);
        expect(yield* world.janitor.needs).toEqual([]);
        const error = yield* world.janitor
          .resolve({ path: world.worktree, fingerprint: "x", action: "delete" })
          .pipe(Effect.flip);
        expect(error.message).toBe("This worktree no longer waits for a decision.");
        expect(yield* world.fs.exists(world.worktree)).toBe(true);
      }),
    ),
  );

  it.live("keeps a file that appears after the last check, and the worktree with it", () =>
    run(
      Effect.gen(function* () {
        const world = yield* janitorWorld();
        yield* world.fs.writeFileString(`${world.worktree}/notes.txt`, "saved\n");
        world.setBeforeCommand((args) =>
          args.includes("reset")
            ? world.fs.writeFileString(`${aside(world)}/late.txt`, "late\n").pipe(Effect.orDie)
            : Effect.void,
        );
        const error = yield* act(world, "archive").pipe(Effect.flip);
        expect((error as Error).message).toMatch(
          /The worktree could not be removed.*The patch is saved at /,
        );
        expect(yield* world.fs.exists(aside(world))).toBe(false);
        expect(yield* world.fs.readFileString(`${world.worktree}/late.txt`)).toBe("late\n");
        expect(world.forcedRemovals()).toEqual([]);
      }),
    ),
  );
});

describe("a worktree set aside while it is removed", () => {
  it.live("keeps what is written to its path after the last snapshot, before the discard", () =>
    run(
      Effect.gen(function* () {
        const world = yield* janitorWorld();
        yield* world.fs.writeFileString(`${world.worktree}/tracked.txt`, "saved edit\n");
        // As a program would that opens the file by name right before `reset --hard`.
        world.setBeforeCommand((args) =>
          args.includes("reset")
            ? world.fs
                .makeDirectory(world.worktree, { recursive: true })
                .pipe(
                  Effect.andThen(
                    world.fs.writeFileString(`${world.worktree}/tracked.txt`, "too late to save\n"),
                  ),
                  Effect.orDie,
                )
            : Effect.void,
        );
        const { archivePath } = yield* act(world, "archive");
        expect(yield* world.fs.readFileString(`${world.worktree}/tracked.txt`)).toBe(
          "too late to save\n",
        );
        expect(yield* world.fs.readFileString(archivePath!)).toContain("+saved edit");
      }),
    ),
  );

  it.live("says where the worktree is when its path was taken and the removal failed", () =>
    run(
      Effect.gen(function* () {
        const world = yield* janitorWorld();
        yield* world.fs.writeFileString(`${world.worktree}/notes.txt`, "work\n");
        world.setBeforeCommand((args) =>
          args.includes("mailsplit")
            ? world.fs
                .makeDirectory(world.worktree)
                .pipe(
                  Effect.andThen(world.fs.writeFileString(`${world.worktree}/other.txt`, "new\n")),
                  Effect.andThen(world.fs.writeFileString(`${aside(world)}/late.txt`, "late\n")),
                  Effect.orDie,
                )
            : Effect.void,
        );
        const error = yield* act(world, "archive").pipe(Effect.flip);
        expect((error as Error).message).toContain(`The worktree is now at ${aside(world)}.`);
        expect(yield* world.fs.readFileString(`${aside(world)}/notes.txt`)).toBe("work\n");
        expect(yield* world.fs.readFileString(`${world.worktree}/other.txt`)).toBe("new\n");
        // A later start must not move it over what is there now.
        yield* world.janitor.recover;
        expect(yield* world.fs.readFileString(`${world.worktree}/other.txt`)).toBe("new\n");
        expect(yield* world.fs.exists(`${aside(world)}/notes.txt`)).toBe(true);
      }),
    ),
  );

  it.live("is moved back at the next start, with Git still knowing it", () =>
    run(
      Effect.gen(function* () {
        const world = yield* janitorWorld();
        yield* world.fs.writeFileString(`${world.worktree}/notes.txt`, "work\n");
        // What a server leaves that stops right after setting the worktree aside.
        yield* world.command(world.repo, ["worktree", "move", world.worktree, aside(world)]);
        yield* world.janitor.recover;
        expect(yield* world.fs.exists(aside(world))).toBe(false);
        expect(yield* world.fs.readFileString(`${world.worktree}/notes.txt`)).toBe("work\n");
        expect(yield* world.command(world.repo, ["worktree", "list", "--porcelain"])).toContain(
          `worktree ${world.worktree.replaceAll("\\", "/")}\n`,
        );
        yield* world.command(world.repo, ["worktree", "prune"]);
        expect(yield* world.command(world.worktree, ["status", "--porcelain"])).toBe(
          "?? notes.txt\n",
        );
      }),
    ),
  );

  it.live.each(["feature", "repository/feature", "repository/replay/feature"])(
    "moves back a folder an earlier process check left, at %s",
    (name) =>
      run(
        Effect.gen(function* () {
          const world = yield* janitorWorld();
          const original = `${yield* world.fs.realPath(world.config.worktreesDir)}/probe/${name}`;
          const left = `${original}.t3-process-probe`;
          yield* world.fs.makeDirectory(left, { recursive: true });
          yield* world.fs.writeFileString(`${left}/kept.txt`, "kept\n");
          // The deepest one is past the folder search: only its thread names it.
          world.setThreads([threadShell({ worktreePath: original })]);
          yield* world.janitor.recover;
          expect(yield* world.fs.readFileString(`${original}/kept.txt`)).toBe("kept\n");
          expect(yield* world.fs.exists(left)).toBe(false);
        }),
      ),
  );

  it.live("never moves a folder outside the managed folders, or one inside a worktree", () =>
    run(
      Effect.gen(function* () {
        const world = yield* janitorWorld();
        const elsewhere = yield* world.temporary("janitor-elsewhere-");
        const outside = `${elsewhere}/feature.t3-process-probe`;
        const inside = `${world.worktree}/fixtures.t3-process-probe`;
        yield* world.fs.makeDirectory(outside);
        yield* world.fs.makeDirectory(inside);
        world.setThreads([threadShell({ worktreePath: `${elsewhere}/feature` })]);
        yield* world.janitor.recover;
        expect(yield* world.fs.exists(outside)).toBe(true);
        expect(yield* world.fs.exists(inside)).toBe(true);
      }),
    ),
  );
});

describe("files created while cleanup runs", () => {
  const editedTrackedFilesOnly = (world: World) =>
    world.setSettings({
      ...world.settings(),
      storageCleanup: { ...world.settings().storageCleanup, worktreeKeepWhen: "tracked-changes" },
    });

  /** Writes a file once, right before the first Git command `at` accepts. */
  const createBefore = (world: World, at: (args: ReadonlyArray<string>) => boolean) => {
    let created = false;
    world.setBeforeCommand((args) =>
      created || !at(args)
        ? Effect.void
        : Effect.suspend(() => {
            created = true;
            return world.fs
              .writeFileString(`${world.worktree}/notes.txt`, "irreplaceable\n")
              .pipe(Effect.orDie);
          }),
    );
  };

  const moments: ReadonlyArray<[string, (args: ReadonlyArray<string>) => boolean]> = [
    // The first command after the measuring walk's last re-check.
    ["after the worktree was measured", (args) => args.join(" ") === "rev-parse --git-common-dir"],
    ["as git clean starts", (args) => args[0] === "clean"],
  ];

  it.live.each(moments)("keeps a file created %s", ([_name, at]) =>
    run(
      Effect.gen(function* () {
        const world = yield* janitorWorld();
        editedTrackedFilesOnly(world);
        createBefore(world, at);
        expect((yield* world.sweep)?.outcome).not.toBe("removed");
        expect(yield* world.fs.readFileString(`${world.worktree}/notes.txt`)).toBe(
          "irreplaceable\n",
        );
      }),
    ),
  );

  it.live.each([
    // The first command after a task folder checkout was measured.
    [
      "after it was measured",
      (args: ReadonlyArray<string>) => args.join(" ") === "rev-parse --absolute-git-dir",
    ],
    ["as git clean starts", (args: ReadonlyArray<string>) => args[0] === "clean"],
  ] as const)("keeps a file created in a task folder checkout %s", ([_name, at]) =>
    run(
      Effect.gen(function* () {
        const world = yield* janitorWorld();
        editedTrackedFilesOnly(world);
        world.setTaskFolderRoot(world.worktree);
        let inspecting = false;
        createBefore(world, (args) => {
          // `submoduleRemoval` asks for the admin directory after the walk; an earlier ask
          // comes before the checkout's first status.
          if (args[0] === "status") inspecting = true;
          return inspecting && at(args);
        });
        yield* world.sweep;
        expect(yield* world.fs.readFileString(`${world.worktree}/notes.txt`)).toBe(
          "irreplaceable\n",
        );
      }),
    ),
  );

  /** An idle No project thread's scratch folder, past the retention. */
  const scratchWorld = Effect.fnUntraced(function* (file: string) {
    const world = yield* janitorWorld();
    editedTrackedFilesOnly(world);
    const folder = NodePath.join(
      yield* world.fs.realPath(world.config.baseDir),
      "scratch",
      "quiet-otter",
    );
    yield* world.fs.makeDirectory(`${folder}/node_modules`, { recursive: true });
    if (file !== "") yield* world.fs.writeFileString(`${folder}/${file}`, "irreplaceable\n");
    world.setThreads([threadShell({ worktreePath: folder, branch: null })]);
    const sweep = world.cleanup.runNow.pipe(
      Effect.map((report) => report.entries.find((entry) => entry.path === folder)),
    );
    return { ...world, folder, sweep };
  });

  it.live.each(["notes.md", ".env"])(
    "keeps a scratch folder holding %s under Edited tracked files",
    (file) =>
      run(
        Effect.gen(function* () {
          const world = yield* scratchWorld(file);
          expect(yield* world.sweep).toMatchObject({
            outcome: "kept",
            reason: `Has local files (${file})`,
          });
          expect(yield* world.fs.readFileString(`${world.folder}/${file}`)).toBe("irreplaceable\n");
        }),
      ),
  );

  // Windows: the process check is opt-in (BANNERET_WINDOWS_PROCESS_CHECK).
  it.live.skipIf(isWindows)("keeps a scratch folder with a running process inside", () =>
    run(
      Effect.gen(function* () {
        const world = yield* scratchWorld("");
        yield* processIn(`${world.folder}/node_modules`);
        expect((yield* world.sweep)?.reason).toMatch(/^A running process is inside it/);
        expect(yield* world.fs.exists(world.folder)).toBe(true);
      }),
    ),
  );

  it.live("removes a scratch folder that holds only installed packages", () =>
    run(
      Effect.gen(function* () {
        const world = yield* scratchWorld("");
        expect(yield* world.sweep).toMatchObject({ outcome: "removed" });
        expect(yield* world.fs.exists(world.folder)).toBe(false);
      }),
    ),
  );
});

describe("the removal log", () => {
  const recorded = <A, E, R>(effect: Effect.Effect<A, E, R>) => {
    const lines: string[] = [];
    const logger = Logger.make(({ message }) => void lines.push(JSON.stringify(message)));
    return effect.pipe(Effect.provide(Logger.layer([logger])), Effect.as(lines));
  };

  it.live("names the path and reason of each automatic removal", () =>
    run(
      Effect.gen(function* () {
        const world = yield* janitorWorld();
        const lines = yield* recorded(world.cleanup.runNow.pipe(Effect.flatMap(logRemovals)));
        const line = lines.find((entry) => entry.includes("removed by cleanup"))!;
        expect(line).toContain(inJson(world.worktree));
        expect(line).toContain("Inactive for 8 days");
      }),
    ),
  );

  it.live("names the path, action and saved patch of each removal its owner chose", () =>
    run(
      Effect.gen(function* () {
        const world = yield* janitorWorld();
        yield* world.fs.writeFileString(`${world.worktree}/notes.txt`, "work\n");
        const lines = yield* recorded(act(world, "archive"));
        const line = lines.find((entry) => entry.startsWith('["banneret worktree removed",'))!;
        expect(line).toContain(inJson(world.worktree));
        expect(line).toContain('"action":"archive"');
        expect(line).toMatch(
          /archive(\/|\\\\)worktrees(\/|\\\\)feature-[0-9TZ]+-on-[0-9a-f]{12}\.patch/,
        );
      }),
    ),
  );
});

describe("a worktree with a submodule, which Git removes only with force", () => {
  const author = ["-c", "user.email=janitor@example.test", "-c", "user.name=Janitor test"];

  /** A pushed worktree with a pushed submodule at `module/`. */
  const submoduleWorld = Effect.fnUntraced(function* () {
    const world = yield* janitorWorld();
    const library = yield* world.temporary("janitor-library-");
    const published = yield* world.temporary("janitor-library-origin-");
    yield* world.command(published, ["init", "--bare", "-b", "main"]);
    yield* world.command(library, ["init", "-b", "main"]);
    yield* world.command(library, [...author, "commit", "--allow-empty", "-m", "library"]);
    yield* world.command(library, ["push", published, "main"]);
    yield* world.command(world.worktree, [
      "-c",
      "protocol.file.allow=always",
      "submodule",
      "add",
      published,
      "module",
    ]);
    yield* world.command(world.worktree, ["commit", "-m", "add library"]);
    yield* world.command(world.worktree, ["push"]);
    return { ...world, module: `${world.worktree}/module` };
  });

  it.live("is removed when both are clean", () =>
    run(
      Effect.gen(function* () {
        const world = yield* submoduleWorld();
        expect((yield* world.sweep)?.outcome).toBe("removed");
      }),
    ),
  );

  type SubmoduleWorld = Effect.Success<ReturnType<typeof submoduleWorld>>;
  const work: ReadonlyArray<[string, (world: SubmoduleWorld) => Effect.Effect<unknown>]> = [
    [
      "a file",
      (world) =>
        world.fs.writeFileString(`${world.module}/notes.txt`, "irreplaceable\n").pipe(Effect.orDie),
    ],
    [
      "a commit",
      (world) =>
        world
          .command(world.module, [...author, "commit", "--allow-empty", "-m", "local only"])
          .pipe(Effect.orDie),
    ],
  ];

  it.live.each(work)("is kept for %s made in the submodule after the last check", ([, make]) =>
    run(
      Effect.gen(function* () {
        const world = yield* submoduleWorld();
        let previous = "";
        let made = false;
        world.setBeforeCommand((args) => {
          const command = args.join(" ");
          // The removal asks for the repository, then the admin directory, after its other checks.
          const removing =
            previous === "rev-parse --git-common-dir" && command === "rev-parse --absolute-git-dir";
          previous = command;
          if (made || !removing) return Effect.void;
          made = true;
          return make(world).pipe(Effect.asVoid);
        });
        const entry = yield* world.sweep;
        expect(made).toBe(true);
        expect(entry?.outcome).toBe("kept");
        expect(yield* world.fs.exists(world.module)).toBe(true);
      }),
    ),
  );

  it.live("is kept for a file in a deinitialized submodule folder, whatever the setting", () =>
    run(
      Effect.gen(function* () {
        const world = yield* submoduleWorld();
        world.setSettings({
          ...world.settings(),
          storageCleanup: {
            ...world.settings().storageCleanup,
            worktreeKeepWhen: "tracked-changes",
          },
        });
        yield* world.command(world.worktree, ["submodule", "deinit", "module"]);
        yield* world.fs.writeFileString(`${world.module}/notes.txt`, "irreplaceable\n");
        expect((yield* world.sweep)?.outcome).toBe("kept");
        expect(yield* world.fs.readFileString(`${world.module}/notes.txt`)).toBe("irreplaceable\n");
      }),
    ),
  );
});
