import { ServerConfig } from "../../config.ts";
// oxlint-disable effecttsgo/node-builtin-import -- lists a scratch folder just before it is deleted.
// Banneret Hub: what automatic cleanup never removes, whatever its settings say. Storage cleanup
// asks while it picks what to remove, again under the workspace lease, and right before
// `git clean` or deleting a scratch folder.
import { GitCommandError, type WorktreeKeepWhen } from "@t3tools/contracts";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import { processInside } from "./processes.ts";

type Git = GitVcsDriver.GitVcsDriver["Service"];

/**
 * Uncommitted, untracked or unpushed work. Ignored files (build output) do not count. Pushed work
 * that is not merged does not count either: removal keeps the branch, and a remote holds it.
 */
export const unsavedWorkReason = Effect.fn("BanneretWorktrees.unsavedWork")(function* (
  git: Git,
  cwd: string,
) {
  const status = yield* git.execute({
    operation: "BanneretWorktrees.status",
    cwd,
    // Explicit, so neither cleanup's settings nor Git's own config can hide untracked files.
    args: ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignore-submodules=none"],
    maxOutputBytes: 64 * 1024,
    appendTruncationMarker: true,
  });
  if (status.stdout !== "") return "has uncommitted or untracked changes";
  const unpushed = yield* git.execute({
    operation: "BanneretWorktrees.unpushed",
    cwd,
    args: ["rev-list", "--max-count=1", "HEAD", "--not", "--remotes"],
  });
  return unpushed.stdout.trim() === "" ? null : "has commits that no remote-tracking ref holds";
});

export const runningProcessReason = Effect.fn("BanneretWorktrees.runningProcess")(function* (
  folder: string,
) {
  const platform = yield* HostProcess.Platform;
  const check = yield* Effect.promise(() => processInside(folder, platform));
  return check.kind === "none"
    ? null
    : check.kind === "inside"
      ? `a running process is inside it (${check.detail})`
      : `running processes could not be checked (${check.detail})`;
});

/**
 * Git removes a worktree with submodules only with force, which deletes whatever is there by then.
 * So the worktree and each submodule are asked once more, right before that removal.
 */
const forcedRemovalReason = Effect.fn("BanneretWorktrees.keepForcedReason")(function* (
  git: Git,
  cwd: string,
) {
  const own = yield* unsavedWorkReason(git, cwd);
  if (own !== null) return own;
  const submodules = yield* git.execute({
    operation: "BanneretWorktrees.submodules",
    cwd,
    args: ["submodule", "foreach", "--recursive", "--quiet", 'printf "%s\\0" "$toplevel/$sm_path"'],
    maxOutputBytes: 64 * 1024,
  });
  for (const submodule of submodules.stdout.split("\0").filter(Boolean)) {
    const reason = yield* unsavedWorkReason(git, submodule);
    if (reason !== null) return `submodule ${reason}`;
  }
  return null;
});

const isGitCommandError = Schema.is(GitCommandError);

/**
 * A delete that stops half way has already taken other files; on Windows one open file is enough.
 * The worktree was clean a moment before, so every tracked file now missing goes back from the
 * index. Otherwise cleanup would keep it for good, as a worktree with uncommitted changes.
 */
export const putBackDeletedFiles = Effect.fn("BanneretWorktrees.putBackDeletedFiles")(
  function* (
    git: Git,
    worktree: string,
    removal: unknown,
    /**
     * A task folder's other checkouts. One removed from inside this one stays gone: an empty
     * folder in its place would pass for a checkout that cannot be removed.
     */
    otherCheckouts: ReadonlyArray<string> = [],
  ) {
    // Only after a delete that started. A refusal deletes nothing, and a file someone else
    // deleted stays deleted.
    if (!isGitCommandError(removal) || !removal.detail.startsWith("fatal: failed to delete"))
      return;
    // Bound to this checkout, so a missing `.git` cannot reach a repository around it.
    const env = { GIT_DIR: `${worktree}/.git`, GIT_WORK_TREE: worktree };
    const missing = yield* git.execute({
      operation: "BanneretWorktrees.missingFiles",
      cwd: worktree,
      env,
      args: ["ls-files", "--deleted", "-z"],
      maxOutputBytes: 16 * 1024 * 1024,
    });
    const removedOnPurpose = new Set(
      otherCheckouts.map((other) =>
        NodePath.relative(worktree, other).split(NodePath.sep).join("/"),
      ),
    );
    const files = missing.stdout
      .split("\0")
      .filter((file) => file !== "" && !removedOnPurpose.has(file));
    if (files.length === 0) return;
    yield* git.execute({
      operation: "BanneretWorktrees.putBackFiles",
      cwd: worktree,
      env,
      args: ["checkout-index", "-z", "--stdin"],
      stdin: files.map((file) => `${file}\0`).join(""),
    });
  },
  Effect.catch((error) =>
    Effect.logWarning("banneret could not put back a half-deleted worktree's files", { error }),
  ),
);

const housekeeping = new Map<string, (cwd: string) => Effect.Effect<boolean>>();

export const installHousekeepingScope = (
  stateDir: string,
  allows: (cwd: string) => Effect.Effect<boolean>,
) =>
  Effect.acquireRelease(
    Effect.sync(() => housekeeping.set(stateDir, allows)),
    () =>
      Effect.sync(() => {
        if (housekeeping.get(stateDir) === allows) housekeeping.delete(stateDir);
      }),
  );

const housekeepingOff = Effect.fn("BanneretWorktrees.housekeepingOff")(function* (cwd: string) {
  const config = yield* Effect.serviceOption(ServerConfig);
  const scope = config._tag === "Some" ? housekeeping.get(config.value.stateDir) : undefined;
  return scope !== undefined && !(yield* scope(cwd));
});

const worktreeReason = Effect.fn("BanneretWorktrees.keepReason")(function* (git: Git, cwd: string) {
  if (yield* housekeepingOff(cwd)) return "worktree housekeeping is off in this workspace";
  // The files are read last, so the answer about them is as fresh as it can be.
  return (yield* runningProcessReason(cwd)) ?? (yield* unsavedWorkReason(git, cwd));
});

/**
 * A scratch folder has no Git, so every file in it is untracked and nothing can bring one back.
 * Installed packages are the exception, as in upstream's own check.
 */
const folderReason = Effect.fn("BanneretWorktrees.keepFolderReason")(function* (folder: string) {
  if (yield* housekeepingOff(folder)) return "worktree housekeeping is off in this workspace";
  const running = yield* runningProcessReason(folder);
  if (running !== null) return running;
  return yield* Effect.promise(() =>
    NodeFSP.readdir(folder).then(
      (names) => {
        const file = names.find((name) => name !== "node_modules");
        return file === undefined ? null : `has local files (${file})`;
      },
      () => "could not be checked for local files",
    ),
  );
});

interface Guard {
  readonly worktree: typeof worktreeReason;
  readonly folder: typeof folderReason;
  readonly forced: typeof forcedRemovalReason;
  /** Files Git does not report, in a deinitialized submodule's folder, also keep a worktree. */
  readonly keepsUntracked: boolean;
  /** `-X` deletes ignored files only, so a file created after the check outlives `git clean`. */
  readonly cleanFlags: "-ffdX" | "-ffdx";
}

/**
 * Why cleanup must keep a worktree or a scratch folder. On unless replaced: only upstream's
 * cleanup tests replace it, because their repositories have no remote, so every commit in them
 * is unpushed, and they expect cleanup to delete untracked files.
 */
export const AutomaticRemovalGuard = Context.Reference<Guard>(
  "t3/banneret/worktrees/guard/AutomaticRemovalGuard",
  {
    defaultValue: () => ({
      worktree: worktreeReason,
      folder: folderReason,
      forced: forcedRemovalReason,
      keepsUntracked: true,
      cleanFlags: "-ffdX",
    }),
  },
);

/** Upstream's own behaviour, for upstream's cleanup tests only. */
export const UPSTREAM_TEST_GUARD: Guard = {
  worktree: () => Effect.succeed(null),
  folder: () => Effect.succeed(null),
  forced: () => Effect.succeed(null),
  keepsUntracked: false,
  cleanFlags: "-ffdx",
};

export const cleanUp = <E>(
  git: Git,
  clean: (cwd: string, args: string[], command: string) => Effect.Effect<void, E>,
) =>
  Effect.fn("BanneretWorktrees.cleanUp")(function* (
    cwd: string,
    rules: { readonly worktreeKeepWhen: WorktreeKeepWhen },
    submodules: { readonly force: boolean },
    /** Upstream runs `git clean` only in the removal phase; the guard still answers in teardown. */
    runClean = true,
  ) {
    if (rules.worktreeKeepWhen !== "tracked-changes" || submodules.force) return null;
    const guard = yield* AutomaticRemovalGuard;
    const reason = yield* guard.worktree(git, cwd);
    if (reason === null && runClean) yield* clean(cwd, ["clean", guard.cleanFlags], "git clean");
    return reason;
  });
