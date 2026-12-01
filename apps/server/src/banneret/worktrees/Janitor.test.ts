import { describe, expect, it } from "@effect/vitest";
import type { GitCommandError, KeptWorktreeAction } from "@t3tools/contracts";
import type { PlatformError } from "effect/PlatformError";
import * as Effect from "effect/Effect";
import * as Logger from "effect/Logger";
import type * as Layer from "effect/Layer";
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

type World = Effect.Success<ReturnType<typeof janitorWorld>>;
const run = <A, E>(
  effect: Effect.Effect<A, E, Layer.Success<typeof worktreeTestLayer> | Scope.Scope>,
) => effect.pipe(Effect.scoped, Effect.provide(worktreeTestLayer));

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

  const squashMerge = Effect.fnUntraced(function* (world: World) {
    yield* world.command(world.repo, ["merge", "--squash", "feature"]);
    yield* world.command(world.repo, ["commit", "-m", "squashed (#7)"]);
    yield* world.command(world.repo, ["push", "origin", "main"]);
  });

  it.live("keeps pushed work its closed pull request never merged, and asks about it", () =>
    run(
      Effect.gen(function* () {
        const world = yield* janitorWorld();
        yield* settledWithPushedWork(world, "closed");
        expect(yield* world.sweep).toMatchObject({
          outcome: "kept",
          reason: "Has commits that are not merged into the default branch",
        });
        expect(yield* world.fs.exists(`${world.worktree}/change.txt`)).toBe(true);
        expect(yield* onlyItem(world)).toMatchObject({
          reason: "Has commits that are not merged into the default branch",
        });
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

  it.live("removes a squash-merged worktree whose remote branch still holds its commits", () =>
    run(
      Effect.gen(function* () {
        const world = yield* janitorWorld();
        yield* settledWithPushedWork(world, "merged");
        yield* squashMerge(world);
        expect(yield* world.sweep).toMatchObject({ outcome: "removed" });
      }),
    ),
  );

  it.live("keeps a squash-merged worktree once the default branch rewrote the same lines", () =>
    run(
      Effect.gen(function* () {
        const world = yield* janitorWorld();
        yield* settledWithPushedWork(world, "merged");
        yield* squashMerge(world);
        yield* world.fs.writeFileString(`${world.repo}/change.txt`, "rewritten\n");
        yield* world.command(world.repo, ["commit", "-am", "rewrite"]);
        yield* world.command(world.repo, ["push", "origin", "main"]);
        expect(yield* world.sweep).toMatchObject({ outcome: "kept" });
      }),
    ),
  );

  it.live("keeps a worktree when no remote says which branch is its default", () =>
    run(
      Effect.gen(function* () {
        const world = yield* janitorWorld();
        yield* world.command(world.repo, ["remote", "set-head", "origin", "--delete"]);
        expect(yield* world.sweep).toMatchObject({ outcome: "kept" });
        expect(yield* world.fs.exists(world.worktree)).toBe(true);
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

  it.live("keeps a worktree with a running process inside it, then removes it once gone", () =>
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
        expect(saved).toContain(world.worktree);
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
        const before = yield* makeWork(world);
        const head = (yield* world.command(world.worktree, ["rev-parse", "HEAD"])).trim();
        const { archivePath, deletedBranch } = yield* act(world, "archive");
        expect(deletedBranch).toBeNull();
        expect(archivePath!.startsWith(`${world.config.baseDir}/archive/worktrees/`)).toBe(true);
        expect(yield* world.fs.exists(world.worktree)).toBe(false);
        expect((yield* world.command(world.repo, ["rev-parse", "feature"])).trim()).toBe(head);
        expect(world.forcedRemovals()).toEqual([]);

        const clone = yield* cloneAtBase(world, archivePath!);
        yield* world.command(clone, ["am", "--keep-cr", archivePath!]);
        expect(yield* files(world, clone)).toEqual(before);
        expect(
          (yield* world.command(clone, ["log", "--format=%s", "-4"])).trim().split("\n"),
        ).toEqual([
          "Uncommitted changes saved by Banneret Hub",
          "Staged changes saved by Banneret Hub",
          "second local commit",
          "first local commit",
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

  it.live("saves unpushed merge commits as one commit with the same files", () =>
    run(
      Effect.gen(function* () {
        const world = yield* janitorWorld();
        yield* world.command(world.worktree, ["checkout", "-b", "side"]);
        yield* world.commit("side.txt", "side\n");
        yield* world.command(world.worktree, ["checkout", "feature"]);
        yield* world.commit("main-line.txt", "main line\n");
        yield* world.command(world.worktree, ["merge", "--no-ff", "-m", "merge side", "side"]);
        const before = yield* files(world, world.worktree);
        const { archivePath } = yield* act(world, "archive");
        const clone = yield* cloneAtBase(world, archivePath!);
        yield* world.command(clone, ["am", archivePath!]);
        expect(yield* files(world, clone)).toEqual(before);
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
    {
      name: "a running process is inside it",
      reason: /a running process is inside it \(sleep, pid \d+\)/,
      arrange: (world) => processIn(world.worktree),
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
        world.setBeforeCommand((args) =>
          args.includes("mailsplit")
            ? world.fs.writeFileString(`${world.worktree}/late.txt`, "late\n").pipe(Effect.orDie)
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
                    .writeFileString(`${world.worktree}/${file}`, "late edit\n")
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

  it.live("says where the patch is when a saved file cannot be deleted", () =>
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

  it.live("removes a clean worktree whose commits a remote holds, with no patch to save", () =>
    run(
      Effect.gen(function* () {
        const world = yield* janitorWorld();
        yield* world.commit("change.txt", "pushed\n");
        yield* world.command(world.worktree, ["push", "origin", "feature"]);
        expect(yield* act(world, "delete")).toEqual({ archivePath: null, deletedBranch: null });
        expect(yield* world.fs.exists(world.worktree)).toBe(false);
        expect((yield* world.command(world.repo, ["branch", "--list", "feature"])).trim()).toBe(
          "feature",
        );
        expect(world.forcedRemovals()).toEqual([]);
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
            ? world.fs.writeFileString(`${world.worktree}/late.txt`, "late\n").pipe(Effect.orDie)
            : Effect.void,
        );
        const error = yield* act(world, "archive").pipe(Effect.flip);
        expect((error as Error).message).toMatch(
          /The worktree could not be removed.*The patch is saved at /,
        );
        expect(yield* world.fs.readFileString(`${world.worktree}/late.txt`)).toBe("late\n");
        expect(world.forcedRemovals()).toEqual([]);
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
        expect(line).toContain(world.worktree);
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
        expect(line).toContain(world.worktree);
        expect(line).toContain('"action":"archive"');
        expect(line).toMatch(/archive\/worktrees\/feature-[0-9TZ]+-on-[0-9a-f]{12}\.patch/);
      }),
    ),
  );
});
