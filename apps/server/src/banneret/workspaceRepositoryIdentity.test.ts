import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Process from "../processRunner.ts";
import * as Repository from "../project/RepositoryIdentityResolver.ts";
import { freshRepositoryIdentity } from "./workspaceRepositoryIdentity.ts";

const services = Layer.merge(Process.layer, Repository.layer).pipe(
  Layer.provideMerge(NodeServices.layer),
);

it.layer(services)("authoritative workspace repository identity", (it) => {
  it.effect("accepts a plain folder and a repository with no remotes", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const runner = yield* Process.ProcessRunner;
      const root = yield* fs.makeTempDirectoryScoped();
      expect(yield* freshRepositoryIdentity(root)).toBeNull();
      const initialized = yield* runner.run({ command: "git", args: ["init", "--bare", root] });
      expect(initialized.code).toBe(0);
      expect(yield* freshRepositoryIdentity(root)).toBeNull();
    }),
  );

  it.effect("refuses a corrupt Git directory and a missing project folder", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      yield* fs.makeDirectory(path.join(root, ".git"));
      for (const folder of [root, path.join(root, "does-not-exist")]) {
        expect((yield* Effect.flip(freshRepositoryIdentity(folder))).message).toBe(
          "Could not verify project repository ownership.",
        );
      }
    }),
  );
});
