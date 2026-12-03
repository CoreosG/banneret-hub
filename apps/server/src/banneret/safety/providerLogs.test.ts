import { ThreadId } from "@t3tools/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { ProviderLogCleanup } from "./providerLogFiles.ts";
import { LocalSecretPolicy } from "./localSecretPolicy.ts";
import { compileSecretPatterns } from "./secretScan.ts";
import { makeEventNdjsonLogStore, resolveThreadSegment } from "../../provider/EventNdjsonLogger.ts";

it.layer(NodeServices.layer)("provider log secrets", (it) => {
  it.effect("masks current and rotated provider logs and blocks writes after cleanup", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped();
      const base = path.join(dir, "events.log");
      const store = yield* makeEventNdjsonLogStore(base, { maxBytes: 120, batchWindowMs: 0 });
      const thread = ThreadId.make("thread-private");
      const token = ["gh", "p_", "Z".repeat(30)].join("");
      const customToken = ["company", "-fixture-", "X".repeat(12)].join("");
      const policy = yield* LocalSecretPolicy;
      const company = compileSecretPatterns([
        { id: "company", pattern: customToken, ignoreCase: false },
      ]);
      policy.register(() => company);
      const event = { details: `check ${token}`, extra: customToken };
      const native = store.logger("native");
      const canonical = store.logger("canonical");
      for (let i = 0; i < 4; i++) {
        yield* native.write(event, thread);
        yield* canonical.write(event, null);
      }
      const files = yield* fs.readDirectory(dir);
      assert.isTrue(files.some((name) => name.startsWith("events._global.log.")));
      assert.isTrue(
        files.some((name) => name.startsWith(`events.${resolveThreadSegment(thread)}.log.`)),
      );
      for (const name of files) {
        const contents = yield* fs.readFileString(path.join(dir, name));
        assert.notInclude(contents, token);
        assert.notInclude(contents, customToken);
        assert.include(contents, "check [redacted]");
      }

      yield* store.deleteThread(thread);
      yield* native.write(event, thread);
      yield* store.close();
      assert.isTrue(
        (yield* fs.readDirectory(dir)).every((name) => name.startsWith("events._global.")),
      );
    }).pipe(Effect.provide(LocalSecretPolicy.layer), Effect.scoped),
  );
  it.effect("deletes only the exact thread's log and blocks only that thread's late writes", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped();
      const store = yield* makeEventNdjsonLogStore(path.join(dir, "events.log"), {
        batchWindowMs: 0,
      });
      yield* Effect.addFinalizer(() => store.close());
      const native = store.logger("native");
      const deleted = ThreadId.make("review-a");
      const kept = ThreadId.make("review--a");
      yield* native.write({ text: "deleted original" }, deleted);
      yield* native.write({ text: "kept original" }, kept);
      yield* store.deleteThread(deleted);
      yield* native.write({ text: "deleted late" }, deleted);
      yield* native.write({ text: "kept late" }, kept);

      const names = yield* fs.readDirectory(dir);
      assert.lengthOf(names, 1);
      const contents = yield* fs.readFileString(path.join(dir, names[0]!));
      assert.include(contents, "kept original");
      assert.include(contents, "kept late");
      assert.notInclude(contents, "deleted");
    }).pipe(Effect.scoped),
  );

  it.effect("removes old per-thread files and rotations on store startup", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped();
      const old = ["events.review-a.log", "events.review-a.log.1"];
      const hashed = `events.${resolveThreadSegment("review-a")}.log`;
      const kept = [
        "events.log",
        "events._global.log",
        "events._global.log.1",
        hashed,
        hashed + ".1",
      ];
      const token = ["gh", "p_", "Z".repeat(30)].join("");
      for (const name of old) yield* fs.writeFileString(path.join(dir, name), token);
      for (const name of kept) yield* fs.writeFileString(path.join(dir, name), "kept");

      for (let i = 0; i < 2; i++) {
        const store = yield* makeEventNdjsonLogStore(path.join(dir, "events.log"));
        yield* store.close();
        assert.sameMembers(yield* fs.readDirectory(dir), kept);
        for (const name of kept)
          assert.strictEqual(yield* fs.readFileString(path.join(dir, name)), "kept");
      }
    }).pipe(Effect.scoped),
  );

  it.effect("reports cleanup failure when the log store could not initialize", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const temp = yield* fs.makeTempFileScoped();
      const init = yield* Effect.result(makeEventNdjsonLogStore(path.join(temp, "events.log")));
      assert.strictEqual(init._tag, "Failure");
      const cleanup = yield* ProviderLogCleanup;
      const result = yield* Effect.result(cleanup.deleteThread(ThreadId.make("review-a")));
      assert.strictEqual(result._tag, "Failure");
    }).pipe(Effect.provide(ProviderLogCleanup.layer), Effect.scoped),
  );
});
