import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { Command } from "effect/cli";
import * as TestConsole from "effect/testing/TestConsole";
import * as Layer from "effect/Layer";

import { SCRATCH_OWNERS_REPAIR_HINT, scratchOwnersCommand } from "./scratchOwnersCli.ts";

it.effect("only points to the app: it shows no workspace or thread, and changes nothing", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-scratch-owners-cli-" });
    const file = path.join(baseDir, "userdata", "banneret", "scratch-owners.json");
    yield* fs.makeDirectory(path.dirname(file), { recursive: true });
    yield* fs.writeFileString(file, "{broken");

    yield* Command.runWith(scratchOwnersCommand, { version: "0.0.0" })([
      "repair",
      "--base-dir",
      baseDir,
    ]);

    assert.deepStrictEqual(yield* TestConsole.logLines, [SCRATCH_OWNERS_REPAIR_HINT]);
    assert.strictEqual(yield* fs.readFileString(file), "{broken");
    assert.deepStrictEqual(yield* fs.readDirectory(path.dirname(file)), ["scratch-owners.json"]);
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, TestConsole.layer))),
);
