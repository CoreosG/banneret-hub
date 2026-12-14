// Banneret Hub: the worktree a move makes when the target project asks new threads to work in one
// (docs/hub/map/orchestrators.md, "Moving a thread").
import {
  BanneretThreadMoveError,
  GitCommandError,
  type OrchestrationV2ThreadShell,
  type ProjectId,
  T3_PROJECT_FILE_NAME,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { parseT3ProjectFile } from "@t3tools/shared/t3ProjectFile";
import type * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";

import { GitWorkflowService } from "../git/GitWorkflowService.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { GitVcsDriver } from "../vcs/GitVcsDriver.ts";
import { TaskFolders } from "../workspace/TaskFolders.ts";
import { threadFolderMark } from "./scratchFolderCleanup.ts";

/**
 * Git and task folders are looked up only when a move needs them, so the many callers of a move
 * that never makes a worktree do not have to provide them. A server without one refuses the move.
 */
const hostService = <I, S>(key: Context.Key<I, S>) =>
  Effect.serviceOption(key).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () =>
          Effect.fail(new BanneretThreadMoveError({ message: "This Hub cannot make worktrees." })),
        onSome: (service) => Effect.succeed(service),
      }),
    ),
  );

const uncommittedFolder =
  "This folder isn’t in the current commit. If it belongs in this repository, commit its files and retry Move to…";

/** A move names its branch for the thread and the project, so the same move can find it again. */
const threadPrefix = (threadId: string) => `banneret/move-${threadFolderMark(threadId)}-`;
const branchPrefix = (threadId: string, projectId: string) =>
  `${threadPrefix(threadId)}${threadFolderMark(projectId)}-`;

/**
 * True when a spawn failure means git is not on the Hub's PATH. The spawner checks cwd before the
 * executable, so ChildProcess NotFound with a descriptor that is not the cwd identifies the binary.
 */
function isMissingGitBinary(error: GitCommandError): boolean {
  if (!(error.cause instanceof PlatformError.PlatformError)) return false;
  const { reason } = error.cause;
  return (
    reason._tag === "NotFound" &&
    reason.module === "ChildProcess" &&
    reason.pathOrDescriptor !== error.cwd
  );
}

/** Whether the thread works in a worktree that a move of it into this project made. */
export const isMoveWorktreeFor = (thread: OrchestrationV2ThreadShell, projectId: ProjectId) =>
  thread.worktreePath !== null &&
  thread.branch?.startsWith(branchPrefix(thread.id, projectId)) === true;

/**
 * A new worktree from the checkout's branch, when the project's settings or t3.json ask for one.
 * Null when the thread should work in the checkout: not asked, no branch with a commit, or a project
 * that tracks repositories (a move makes no task folder). `moveSetupScript.ts` says when the setup
 * script runs in it.
 */
export const createMoveWorktree = Effect.fn("BanneretThreadMove.createWorktree")(function* (
  threadId: string,
  target: { readonly projectId: ProjectId; readonly workspaceRoot: string },
) {
  const { projectId, workspaceRoot: cwd } = target;
  const project = yield* (yield* ProjectService).getById(projectId);
  const fs = yield* FileSystem.FileSystem;
  const file = yield* fs
    .readFileString(`${cwd}/${T3_PROJECT_FILE_NAME}`)
    .pipe(Effect.orElseSucceed(() => null));
  const { settings } = resolveProjectSettings(
    yield* (yield* ServerSettingsService).getSettings,
    projectId,
    Option.getOrUndefined(project),
    file === null ? null : parseT3ProjectFile(file),
  );
  if (settings.defaultThreadEnvMode !== "worktree") return null;
  if ((yield* (yield* hostService(TaskFolders)).plan({ projectId })) !== null) return null;
  const git = yield* hostService(GitWorkflowService);
  const path = yield* Path.Path;
  const base = yield* git.currentBranch(cwd);
  if (base === null || !(yield* git.hasCommit({ cwd, refName: "HEAD" }))) {
    // A missing Git executable also yields a null branch. Confirm the fallback before using a shared checkout.
    const findGitAncestor = (dir: string): Effect.Effect<boolean, BanneretThreadMoveError> =>
      fs.exists(path.join(dir, ".git")).pipe(
        Effect.tapError((cause) => Effect.logWarning("Could not check the project folder", cause)),
        Effect.mapError(
          () =>
            new BanneretThreadMoveError({
              message: "Could not check for a Git repository. Retry the move.",
            }),
        ),
        Effect.flatMap((found) => {
          if (found) return Effect.succeed(true);
          const parent = path.dirname(dir);
          if (parent === dir) return Effect.succeed(false);
          return findGitAncestor(parent);
        }),
      );
    const physical = yield* fs.realPath(cwd).pipe(
      Effect.tapError((cause) => Effect.logWarning("Could not resolve the project folder", cause)),
      Effect.mapError(
        () =>
          new BanneretThreadMoveError({
            message: "Could not open the project folder. Check its location and retry the move.",
          }),
      ),
    );
    if (yield* findGitAncestor(physical)) {
      const driver = yield* hostService(GitVcsDriver);
      const result = yield* driver
        .execute({
          operation: "BanneretThreadMove.probeWorkTree",
          cwd,
          args: [
            "--no-optional-locks",
            "status",
            "--porcelain=v2",
            "--branch",
            "--untracked-files=no",
          ],
          timeoutMs: 5_000,
        })
        .pipe(
          Effect.tapError((cause) => Effect.logWarning("Could not check the Git branch", cause)),
          Effect.mapError(
            (error) =>
              new BanneretThreadMoveError({
                message: isMissingGitBinary(error)
                  ? "Git is not available in this Hub's PATH. Add git to PATH and restart the Hub, then retry the move."
                  : "The Hub could not confirm the worktree's branch state. Retry the move.",
              }),
          ),
        );
      const lines = result.stdout.split(/\r?\n/);
      if (
        !lines.includes("# branch.oid (initial)") &&
        !lines.includes("# branch.head (detached)")
      ) {
        return yield* new BanneretThreadMoveError({
          message: "The Hub could not confirm the worktree's branch state. Retry the move.",
        });
      }
    }
    return null;
  }
  const remote = settings.newWorktreesStartFromOrigin
    ? yield* git.fetchWorktreeBaseCommit({ cwd, refName: base })
    : null;
  if (remote !== null) {
    const driver = yield* hostService(GitVcsDriver);
    const treeType = (ref: string) =>
      driver
        .execute({
          operation: "moveWorktree.checkProjectTree",
          cwd,
          args: ["cat-file", "-t", `${ref}:./`],
          allowNonZeroExit: true,
        })
        .pipe(Effect.map((result) => (result.exitCode === 0 ? result.stdout.trim() : null)));
    if ((yield* treeType(remote.commitSha)) !== "tree") {
      return yield* new BanneretThreadMoveError({
        message:
          (yield* treeType("HEAD")) === "tree"
            ? "This folder is missing on the remote branch. Add it there or turn off “Start new worktrees from remote” and retry Move to…"
            : uncommittedFolder,
      });
    }
  }
  const token = (yield* (yield* SecureRandom.SecureRandom).uuidV4()).slice(0, 8);
  const { worktree } = yield* git
    .createWorktree({
      cwd,
      refName: remote?.commitSha ?? base,
      newRefName: `${branchPrefix(threadId, projectId)}${token}`,
      baseRefName: remote ? `refs/remotes/${remote.remoteRefName}` : base,
      path: null,
    })
    .pipe(
      Effect.mapError((error) =>
        error._tag === "GitCommandError" &&
        error.operation === "GitVcsDriver.createWorktree" &&
        error.command === "git worktree add" &&
        error.detail.startsWith(
          `Cannot create a worktree from "${error.cwd}" because it is not tracked by the Git repository`,
        )
          ? new BanneretThreadMoveError({
              message: uncommittedFolder,
            })
          : error,
      ),
    );
  return {
    path: worktree.path,
    branch: worktree.refName,
    /** Takes the worktree and its branch away again, for a move that failed. */
    remove: git
      .removeWorktree({ cwd, path: worktree.path, force: true })
      .pipe(
        Effect.andThen(git.deleteLocalBranch({ cwd, refName: worktree.refName, force: true })),
        Effect.ignoreCause({ log: true }),
      ),
  };
});

/**
 * Whether the thread works in a worktree an earlier move made that holds nothing of its own: still
 * on that branch, no changed or new file, and every commit also on another branch. Moving on then
 * leaves no work behind. Anything that cannot be read counts as work.
 */
export const isUntouchedMoveWorktree = Effect.fn("BanneretThreadMove.isUntouchedWorktree")(
  function* (thread: OrchestrationV2ThreadShell) {
    const { worktreePath: cwd, branch } = thread;
    if (cwd === null || !branch?.startsWith(threadPrefix(thread.id))) return false;
    return yield* Effect.gen(function* () {
      const git = yield* hostService(GitVcsDriver);
      const read = (...args: ReadonlyArray<string>) =>
        git
          .execute({ operation: "BanneretThreadMove.readWorktree", cwd, args, timeoutMs: 10_000 })
          .pipe(Effect.map((result) => result.stdout.trim()));
      if ((yield* read("symbolic-ref", "--quiet", "--short", "HEAD")) !== branch) return false;
      if ((yield* read("status", "--porcelain", "--untracked-files=normal")) !== "") return false;
      // Branches only: the Hub's own checkpoint refs also contain the commits.
      const holders = yield* read(
        "for-each-ref",
        "--contains=HEAD",
        "--format=%(refname)",
        "refs/heads",
        "refs/remotes",
      );
      return holders.split("\n").some((ref) => ref !== "" && ref !== `refs/heads/${branch}`);
    }).pipe(Effect.orElseSucceed(() => false));
  },
);
