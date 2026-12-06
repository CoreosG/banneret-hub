import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { rotatingSink } from "./providerLogSink.ts";

it.layer(NodeServices.layer)("provider log sink", (it) => {
  it.effect("opens and rotates a private log without listing its directory", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "provider-log-sink-" });
      const filePath = path.join(dir, "native.log");
      let listed = 0;
      let rotations = 0;
      const rotate = () =>
        fs.rename(filePath, `${filePath}.01`).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              rotations++;
            }),
          ),
        );
      const sink = yield* rotatingSink({ rotate }, { filePath, maxBytes: 8, maxFiles: 2 }).pipe(
        Effect.provideService(FileSystem.FileSystem, {
          ...fs,
          readDirectory: () =>
            Effect.sync(() => {
              listed++;
              return [];
            }),
        }),
      );

      yield* sink.write("12345\n");
      yield* sink.write("67890\n");

      assert.strictEqual(listed, 0);
      assert.strictEqual(rotations, 1);
      assert.strictEqual(yield* fs.readFileString(`${filePath}.01`), "12345\n");
      assert.strictEqual(yield* fs.readFileString(filePath), "67890\n");
    }),
  );
});
