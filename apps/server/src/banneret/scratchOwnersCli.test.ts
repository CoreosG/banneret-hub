import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as NetService from "@t3tools/shared/Net";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { Command } from "effect/cli";

import { scratchOwnersCommand } from "./scratchOwnersCli.ts";

it.effect("refuses, and changes nothing, when no server runs", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-scratch-owners-cli-" });
    const file = path.join(baseDir, "userdata", "banneret", "scratch-owners.json");
    yield* fs.makeDirectory(path.dirname(file), { recursive: true });
    yield* fs.writeFileString(file, "{broken");

    const error = yield* Command.runWith(scratchOwnersCommand, { version: "0.0.0" })([
      "repair",
      "--yes",
      "--base-dir",
      baseDir,
    ]).pipe(Effect.flip);

    assert.strictEqual(error._tag, "ScratchOwnersCliError");
    assert.include(error.message, "No running T3 Code server");
    assert.strictEqual(yield* fs.readFileString(file), "{broken");
    assert.deepStrictEqual(yield* fs.readDirectory(path.dirname(file)), ["scratch-owners.json"]);
  }).pipe(
    Effect.scoped,
    Effect.provide(
      Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        NetService.layer,
        ConfigProvider.layer(ConfigProvider.fromEnv({ env: { T3CODE_PORT: "3773" } })),
      ),
    ),
  ),
);
