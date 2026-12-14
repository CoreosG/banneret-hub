// The worktree a move makes, over real Git.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  BanneretThreadMoveError,
  DEFAULT_SERVER_SETTINGS,
  GitCommandError,
  type OrchestrationV2ThreadShell,
  ProjectId,
  type ServerSettings,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";

import * as ServerConfig from "../config.ts";
import { GitWorkflowService } from "../git/GitWorkflowService.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import { TaskFolders } from "../workspace/TaskFolders.ts";
import { createMoveWorktree, isMoveWorktreeFor, isUntouchedMoveWorktree } from "./moveWorktree.ts";

const projectId = ProjectId.make("project:move-worktree");
const threadId = ThreadId.make("thread:move-worktree");

/** The workflow service only adds settings lookups on top of the driver, so the driver stands in. */
const layerWorkflow = Layer.unwrap(
  Effect.gen(function* () {
    const git = yield* GitVcsDriver.GitVcsDriver;
    const read = (cwd: string, ...args: ReadonlyArray<string>) =>
      git.execute({ operation: "move-worktree-test", cwd, args, allowNonZeroExit: true }).pipe(
        Effect.map((result) => (result.exitCode === 0 ? result.stdout.trim() : null)),
        Effect.orDie,
      );
    return Layer.mock(GitWorkflowService)({
      createWorktree: git.createWorktree,
      fetchWorktreeBaseCommit: git.fetchWorktreeBaseCommit,
      removeWorktree: git.removeWorktree,
      deleteLocalBranch: git.deleteLocalBranch,
      currentBranch: (cwd) => read(cwd, "symbolic-ref", "--short", "--quiet", "HEAD"),
      hasCommit: ({ cwd, refName }) =>
        read(cwd, "rev-parse", "--verify", "--quiet", `${refName}^{commit}`).pipe(
          Effect.map((commit) => commit !== null),
        ),
    });
  }),
);

const layerFor = (settings: Partial<ServerSettings>) =>
  Layer.mergeAll(
    layerWorkflow,
    Layer.mock(ProjectService)({ getById: () => Effect.succeedNone }),
    Layer.mock(ServerSettingsService)({
      getSettings: Effect.succeed({
        ...DEFAULT_SERVER_SETTINGS,
        newWorktreesStartFromOrigin: false,
        ...settings,
      }),
    }),
    Layer.mock(TaskFolders)({ plan: () => Effect.succeed(null) }),
  ).pipe(
    Layer.provideMerge(
      GitVcsDriver.layer.pipe(
        Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-move-worktree-" })),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  );

const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const root = yield* fs.realPath(
    yield* fs.makeTempDirectoryScoped({ prefix: "t3-move-worktree-repo-" }),
  );
  const run = (cwd: string, ...args: ReadonlyArray<string>) =>
    git.execute({ operation: "move-worktree-test", cwd, args });
  const write = (folder: string, name: string, text: string) =>
    fs.writeFileString(path.join(folder, name), text);
  const commit = Effect.fnUntraced(function* (folder: string, name: string) {
    yield* write(folder, name, `${name}\n`);
    yield* run(folder, "add", ".");
    yield* run(folder, "commit", "-m", name);
  });
  const init = Effect.gen(function* () {
    yield* run(root, "init", "-b", "main");
    yield* run(root, "config", "user.email", "move@example.test");
    yield* run(root, "config", "user.name", "Move");
    yield* commit(root, "README.md");
  });
  return { fs, root, run, write, commit, init, target: { projectId, workspaceRoot: root } };
});

const shell = (worktreePath: string, branch: string) =>
  ({ id: threadId, worktreePath, branch }) as OrchestrationV2ThreadShell;

it.live("makes a worktree on a branch of its own, which stops being untouched once used", () =>
  Effect.gen(function* () {
    const { fs, root, run, write, commit, init, target } = yield* fixture;
    yield* init;
    const worktree = yield* createMoveWorktree(threadId, target);
    assert.isNotNull(worktree);
    const { path, branch } = worktree!;
    assert.notEqual(path, root);
    assert.isTrue(yield* fs.exists(`${path}/README.md`));
    const thread = shell(path, branch);
    assert.isTrue(isMoveWorktreeFor(thread, projectId));
    assert.isFalse(isMoveWorktreeFor(thread, ProjectId.make("project:elsewhere")));
    assert.isTrue(yield* isUntouchedMoveWorktree(thread));

    yield* write(path, "notes.txt", "draft\n");
    assert.isFalse(yield* isUntouchedMoveWorktree(thread));
    // A commit only this branch has is work too.
    yield* commit(path, "notes.txt");
    assert.isFalse(yield* isUntouchedMoveWorktree(thread));
    // Once another branch has it, moving on leaves nothing behind.
    yield* run(root, "merge", "--ff-only", branch);
    assert.isTrue(yield* isUntouchedMoveWorktree(thread));

    yield* worktree!.remove;
    assert.isFalse(yield* fs.exists(path));
    assert.isFalse(yield* isUntouchedMoveWorktree(thread));
  }).pipe(Effect.scoped, Effect.provide(layerFor({ defaultThreadEnvMode: "worktree" }))),
);

it.live("follows the project's t3.json when no setting picks the workspace", () =>
  Effect.gen(function* () {
    const { write, root, init, target } = yield* fixture;
    yield* init;
    assert.isNull(yield* createMoveWorktree(threadId, target));
    yield* write(root, "t3.json", `{ "defaultThreadEnvMode": "worktree" }`);
    const worktree = yield* createMoveWorktree(threadId, target);
    assert.isNotNull(worktree);
    yield* worktree!.remove;
  }).pipe(Effect.scoped, Effect.provide(layerFor({ defaultThreadEnvMode: null }))),
);

it.live("stays in the checkout when there is nothing to branch from", () =>
  Effect.gen(function* () {
    const { run, init, target } = yield* fixture;
    // Not a repository, then a repository with no commit, then a detached HEAD.
    assert.isNull(yield* createMoveWorktree(threadId, target));
    yield* run(target.workspaceRoot, "init", "-b", "main");
    assert.isNull(yield* createMoveWorktree(threadId, target));
    yield* init;
    yield* run(target.workspaceRoot, "checkout", "--detach");
    assert.isNull(yield* createMoveWorktree(threadId, target));
  }).pipe(Effect.scoped, Effect.provide(layerFor({ defaultThreadEnvMode: "worktree" }))),
);

/**
 * Wraps the real GitVcsDriver so that `git status` fails with a spawn error that isMissingGitBinary
 * recognises, while every other git command passes through unchanged. Used to test that
 * createMoveWorktree refuses the move with an actionable message when git is not in PATH.
 */
const layerNoGitBinary = Layer.effect(
  GitVcsDriver.GitVcsDriver,
  Effect.gen(function* () {
    const real = yield* GitVcsDriver.GitVcsDriver;
    return {
      ...real,
      execute: (input: Parameters<typeof real.execute>[0]) =>
        input.args[1] === "status"
          ? Effect.fail(
              new GitCommandError({
                operation: input.operation,
                command: "git",
                cwd: input.cwd,
                argumentCount: input.args.length,
                detail: "Failed to spawn Git process.",
                cause: PlatformError.systemError({
                  _tag: "NotFound",
                  module: "ChildProcess",
                  method: "spawn",
                  pathOrDescriptor: "git",
                }),
              }),
            )
          : real.execute(input),
    };
  }),
);

it.live(
  "refuses the move with an actionable error when the project is on a git branch but git is not in PATH",
  () =>
    Effect.gen(function* () {
      const { run, init, target } = yield* fixture;
      yield* init;
      // Detach so the workflow mock's currentBranch returns null, which mirrors production:
      // probeWorkTree swallows the git spawn error and detectGitRepositoryForStatus returns false.
      yield* run(target.workspaceRoot, "checkout", "--detach");
      const error = yield* Effect.flip(createMoveWorktree(threadId, target));
      assert.include(error.message, "PATH");
    }).pipe(
      Effect.scoped,
      Effect.provide(
        layerNoGitBinary.pipe(Layer.provideMerge(layerFor({ defaultThreadEnvMode: "worktree" }))),
      ),
    ),
);
it.live("asks for a commit before moving to an untracked or staged project folder", () =>
  Effect.gen(function* () {
    const { fs, root, run, write, init } = yield* fixture;
    yield* init;

    const pkg = `${root}/pkg`;
    yield* fs.makeDirectory(pkg);
    yield* write(pkg, "index.ts", "export {}\n");
    const nested = { projectId, workspaceRoot: pkg };

    const expected =
      "This folder isn’t in the current commit. If it belongs in this repository, commit its files and retry Move to…";
    const untrackedErr = yield* Effect.flip(createMoveWorktree(threadId, nested));
    assert.equal(untrackedErr.message, expected);

    yield* run(root, "add", "pkg");
    const stagedErr = yield* Effect.flip(createMoveWorktree(threadId, nested));
    assert.equal(stagedErr.message, expected);

    yield* run(root, "commit", "-m", "add pkg");
    const worktree = yield* createMoveWorktree(threadId, nested);
    assert.isNotNull(worktree);
    yield* worktree!.remove;
  }).pipe(Effect.scoped, Effect.provide(layerFor({ defaultThreadEnvMode: "worktree" }))),
);

const nestedFixture = Effect.gen(function* () {
  const { root: main, fs, run, commit, init } = yield* fixture;
  yield* init;
  const path = yield* Path.Path;
  const bare = yield* fs.makeTempDirectoryScoped({ prefix: "t3-move-origin-" });
  const pkg = path.join(main, "a/b/c/d/e/f/QA-Neighbor");
  yield* fs.makeDirectory(pkg, { recursive: true });
  const cloneOrigin = Effect.gen(function* () {
    yield* run(main, "clone", "--bare", ".", bare);
    yield* run(main, "remote", "add", "origin", bare);
  });
  return { main, pkg, run, commit, cloneOrigin };
});

it.live(
  "succeeds at the exact remote SHA when the nested project folder is present on origin",
  () =>
    Effect.gen(function* () {
      const { main, pkg, run, commit, cloneOrigin } = yield* nestedFixture;

      yield* commit(pkg, "index.ts");
      yield* cloneOrigin;
      // Add a local-only commit so local HEAD diverges from origin/main.
      yield* commit(pkg, "local-only.ts");
      const originSha = yield* run(main, "rev-parse", "HEAD^").pipe(
        Effect.map((r) => r.stdout.trim()),
      );

      const nested = { projectId, workspaceRoot: pkg };
      const worktree = yield* createMoveWorktree(threadId, nested);
      assert.isNotNull(worktree);
      const worktreeSha = yield* run(worktree!.path, "rev-parse", "HEAD").pipe(
        Effect.map((r) => r.stdout.trim()),
      );
      assert.equal(worktreeSha, originSha, "worktree HEAD must be origin/main's commit, not local");
      yield* worktree!.remove;
    }).pipe(
      Effect.scoped,
      Effect.provide(
        layerFor({ defaultThreadEnvMode: "worktree", newWorktreesStartFromOrigin: true }),
      ),
    ),
);

it.live(
  "refuses before creating a worktree when the nested folder is absent from the remote commit",
  () =>
    Effect.gen(function* () {
      const { main, pkg, run, commit, cloneOrigin } = yield* nestedFixture;
      yield* cloneOrigin;
      const nested = { projectId, workspaceRoot: pkg };
      const local = yield* Effect.flip(createMoveWorktree(threadId, nested));
      assert.include(local.message, "commit its files");
      yield* commit(pkg, "index.ts");
      const before = yield* run(main, "worktree", "list", "--porcelain");
      const err = yield* Effect.flip(createMoveWorktree(threadId, nested));
      assert.instanceOf(err, BanneretThreadMoveError);
      assert.include(err.message, "remote branch");
      // No worktree or branch was created for the move.
      const after = yield* run(main, "worktree", "list", "--porcelain");
      assert.equal(after.stdout, before.stdout);
      const branches = yield* run(
        main,
        "for-each-ref",
        "--format=%(refname)",
        "refs/heads/banneret/",
      ).pipe(Effect.map((r) => r.stdout.trim()));
      assert.equal(branches, "");
    }).pipe(
      Effect.scoped,
      Effect.provide(
        layerFor({ defaultThreadEnvMode: "worktree", newWorktreesStartFromOrigin: true }),
      ),
    ),
);
