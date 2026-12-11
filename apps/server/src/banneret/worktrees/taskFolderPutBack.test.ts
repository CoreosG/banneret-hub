import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../../config.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import * as TaskFolders from "../../workspace/TaskFolders.ts";
import {
  layerTaskFoldersWithGit,
  taskFoldersTestProjectId,
  type TaskFoldersTestState,
} from "../../workspace/TaskFolders.testkit.ts";

const state: TaskFoldersTestState = { workspaceRoot: "/unset", trackedFolders: [], thread: null };
const layer = layerTaskFoldersWithGit(state).pipe(
  Layer.provideMerge(
    GitVcsDriver.layer.pipe(
      Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "banneret-put-back-" })),
      Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    ),
  ),
);

// Windows: chmod cannot stop a delete; openFiles.windows.test.ts stops one with an open file.
it.live.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "puts a task folder's tracked files back when cleanup cannot finish deleting a checkout",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const git = yield* GitVcsDriver.GitVcsDriver;
      const run = (cwd: string, ...args: ReadonlyArray<string>) =>
        git
          .execute({ operation: "put-back-test", cwd, args })
          .pipe(Effect.map((result) => result.stdout.trim()));
      const repository = Effect.fnUntraced(function* (folder: string) {
        yield* fs.makeDirectory(folder, { recursive: true });
        yield* run(folder, "init", "-b", "main");
        yield* run(folder, "config", "user.email", "put-back@example.test");
        yield* run(folder, "config", "user.name", "Put back");
        yield* fs.writeFileString(path.join(folder, "README.md"), "kept\n");
        yield* fs.writeFileString(path.join(folder, ".gitignore"), "dist/\n");
        yield* run(folder, "add", ".");
        yield* run(folder, "commit", "-m", "initial");
      });
      const tmp = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      // A project that records the repository inside it, so its worktree holds the other one.
      const project = path.join(tmp, "p");
      const lib = path.join(project, "lib");
      yield* repository(project);
      yield* repository(lib);
      yield* run(project, "add", "lib");
      yield* run(project, "commit", "-m", "record lib");
      state.workspaceRoot = project;
      state.trackedFolders = [{ path: lib, name: "lib" }];

      const taskFolders = yield* TaskFolders.TaskFolders;
      const plan = yield* taskFolders.plan({ projectId: taskFoldersTestProjectId });
      const { taskFolder } = yield* taskFolders.create({
        plan: plan!,
        branch: "feature",
        projectStart: { refName: "main", baseRefName: "main" },
        startFromOrigin: false,
        projectCommands: "permitted",
      });
      const root = taskFolder.root;
      const nested = path.join(root, "lib");

      /** A build output folder nothing can be deleted from. */
      const seal = Effect.fnUntraced(function* (checkout: string) {
        const sealed = path.join(checkout, "dist", "sealed");
        yield* fs.makeDirectory(sealed, { recursive: true });
        yield* fs.writeFileString(path.join(sealed, "app.js"), "built\n");
        yield* Effect.addFinalizer(() => fs.chmod(sealed, 0o700).pipe(Effect.ignore));
        yield* fs.chmod(sealed, 0o500);
        return fs.chmod(sealed, 0o700);
      });
      // As storage cleanup does: the project's checkout is forced once its gitlink is gone.
      const cleanUp = taskFolders.remove({
        root,
        force: false,
        forget: true,
        projectCommands: "permitted",
        inspect: (checkout) =>
          Effect.succeed({ keep: null, force: checkout.worktreePath === root }),
      });
      const readme = (checkout: string) => fs.readFileString(path.join(checkout, "README.md"));

      const unsealNested = yield* seal(nested);
      assert.deepEqual((yield* cleanUp).removed, []);
      assert.equal(yield* readme(nested), "kept\n");
      assert.equal(yield* run(nested, "status", "--porcelain"), "");
      yield* unsealNested;

      const unsealRoot = yield* seal(root);
      assert.deepEqual((yield* cleanUp).removed, [nested]);
      assert.equal(yield* readme(root), "kept\n");
      // The removed repository stays removed.
      assert.isFalse(yield* fs.exists(nested));
      yield* unsealRoot;

      assert.deepEqual((yield* cleanUp).kept, []);
      assert.isFalse(yield* fs.exists(root));
    }).pipe(Effect.scoped, Effect.provide(layer)),
);
