// oxlint-disable effecttsgo/node-builtin-import -- looks for folders and renames them back, never over anything.
// Banneret Hub: Archive and Delete work on the worktree moved aside, so nothing that opens it by
// its path can write into it while it is saved and removed. A server that stops there leaves it
// aside. So did an earlier build's Windows process check, which renamed a worktree and back.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import { withWorkspaceLease } from "../../workspace/workspaceLease.ts";

export const SET_ASIDE_SUFFIX = ".banneret-removing";
const LEFTOVER_SUFFIXES = [SET_ASIDE_SUFFIX, ".t3-process-probe"];

type Git = GitVcsDriver.GitVcsDriver["Service"];

class PutBackError extends Schema.TaggedError<PutBackError>()("PutBackError", {
  detail: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return this.detail;
  }
}

/** Anything at all is at the path, a dangling link included. Doubt answers yes. */
export const occupied = (target: string) =>
  Effect.promise(() =>
    NodeFSP.lstat(target).then(
      () => true,
      (error: NodeJS.ErrnoException) => error.code !== "ENOENT",
    ),
  );

/** Moves a set-aside worktree back. Does nothing when it is gone, and never replaces anything. */
export const putBack = Effect.fn("BanneretWorktrees.putBack")(function* (
  git: Git,
  aside: string,
  original: string,
) {
  if (!(yield* occupied(aside))) return false;
  if (yield* occupied(original))
    return yield* new PutBackError({ detail: `Something else is now at ${original}.` });
  yield* Effect.tryPromise({
    try: () => NodeFSP.rename(aside, original),
    catch: (cause) =>
      new PutBackError({ detail: `${aside} could not be moved back to ${original}.`, cause }),
  });
  // Git records where a worktree is. After `git worktree move` it still names the aside folder.
  if (yield* occupied(NodePath.join(original, ".git")))
    yield* git.execute({
      operation: "BanneretWorktrees.repair",
      cwd: original,
      args: ["worktree", "repair"],
    });
  return true;
});

const directories = (parent: string) =>
  NodeFSP.readdir(parent, { withFileTypes: true }).then(
    (entries) =>
      entries
        .filter((entry) => entry.isDirectory())
        .map((entry) => NodePath.join(parent, entry.name)),
    () => [],
  );

const isLeftover = (folder: string) => LEFTOVER_SUFFIXES.some((suffix) => folder.endsWith(suffix));

/**
 * Leftover folders in the managed folders, at `<root>/<name>` and `<root>/<folder>/<name>`.
 * A worktree's own contents are never searched. `recorded` finds the ones nested deeper.
 */
async function findLeftovers(roots: ReadonlyArray<string>, recorded: ReadonlyArray<string>) {
  const found = new Set<string>();
  for (const root of roots) {
    for (const entry of await directories(root)) {
      if (isLeftover(entry)) found.add(entry);
      else if (!(await NodeFSP.lstat(NodePath.join(entry, ".git")).catch(() => null)))
        for (const nested of await directories(entry)) if (isLeftover(nested)) found.add(nested);
    }
  }
  for (const worktree of recorded) {
    for (const suffix of LEFTOVER_SUFFIXES) {
      const aside = `${worktree}${suffix}`;
      if ((await NodeFSP.lstat(aside).catch(() => null))?.isDirectory()) found.add(aside);
    }
  }
  return [...found];
}

/**
 * Moves every leftover back whose own path is free. One whose path is taken stays and is logged.
 * `recorded` are thread worktree paths, already limited to the managed folders.
 */
export const recoverSetAside = Effect.fn("BanneretWorktrees.recover")(function* (
  git: Git,
  roots: ReadonlyArray<string>,
  recorded: ReadonlyArray<string>,
) {
  for (const aside of yield* Effect.promise(() => findLeftovers(roots, recorded))) {
    const suffix = LEFTOVER_SUFFIXES.find((entry) => aside.endsWith(entry))!;
    const original = aside.slice(0, -suffix.length);
    yield* withWorkspaceLease(original, putBack(git, aside, original)).pipe(
      Effect.flatMap((moved) =>
        moved
          ? Effect.logWarning("banneret worktree moved back after an interrupted action", {
              path: original,
              from: aside,
            })
          : Effect.void,
      ),
      Effect.catchCause((cause) =>
        Effect.logWarning("banneret worktree is still set aside", {
          path: original,
          at: aside,
          cause,
        }),
      ),
    );
  }
});
