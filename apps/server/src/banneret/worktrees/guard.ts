// Banneret Hub: what automatic cleanup never removes, whatever its settings say. Storage cleanup
// asks right before it cleans or removes a worktree, and again under the workspace lease.
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

import type * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import { processInside } from "./processes.ts";

type Git = GitVcsDriver.GitVcsDriver["Service"];

/**
 * Whether a remote's default branch already holds everything HEAD adds: the commits themselves,
 * or, after a squash or rebase merge, the same files (merging HEAD would change nothing).
 * Any doubt answers no: no known default branch, a conflict, or a Git error.
 */
const isMerged = Effect.fn("BanneretWorktrees.isMerged")(function* (git: Git, cwd: string) {
  const read = (args: string[]) =>
    git.execute({
      operation: "BanneretWorktrees.merged",
      cwd,
      args,
      allowNonZeroExit: true,
      maxOutputBytes: 64 * 1024,
      appendTruncationMarker: true,
    });
  const defaults = yield* read(["for-each-ref", "--format=%(symref)", "refs/remotes/*/HEAD"]);
  if (defaults.exitCode !== 0) return false;
  for (const ref of defaults.stdout.split("\n").filter(Boolean)) {
    if ((yield* read(["merge-base", "--is-ancestor", "HEAD", ref])).exitCode === 0) return true;
    // Needs Git 2.38; an older Git fails here and the worktree stays.
    const merged = yield* read(["merge-tree", "--write-tree", ref, "HEAD"]);
    if (merged.exitCode !== 0) continue;
    const tree = yield* read(["rev-parse", "--verify", `${ref}^{tree}`]);
    if (tree.exitCode === 0 && merged.stdout.split("\n")[0] === tree.stdout.trim()) return true;
  }
  return false;
});

/** Uncommitted, untracked, unpushed or unmerged work. Ignored files (build output) do not count. */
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
  if (unpushed.stdout.trim() !== "") return "has commits that no remote-tracking ref holds";
  return (yield* isMerged(git, cwd))
    ? null
    : "has commits that are not merged into the default branch";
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

const automaticRemovalReason = Effect.fn("BanneretWorktrees.keepReason")(function* (
  git: Git,
  cwd: string,
) {
  // Git first: its own process runs inside the worktree and has exited by the process check.
  return (yield* unsavedWorkReason(git, cwd)) ?? (yield* runningProcessReason(cwd));
});

/**
 * Why cleanup must keep a worktree. On unless replaced: only upstream's cleanup tests replace
 * it, because their repositories have no remote, so every commit in them is unpushed.
 */
export const AutomaticRemovalGuard = Context.Reference<typeof automaticRemovalReason>(
  "t3/banneret/worktrees/guard/AutomaticRemovalGuard",
  { defaultValue: () => automaticRemovalReason },
);
