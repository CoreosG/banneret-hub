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

  it.effect("reconciles old and hashed thread logs on startup and scrubs retained logs once", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped();
      const base = path.join(dir, "events.log");
      const live = ThreadId.make("review-a");
      const orphan = "thread-project-12345678-1234-1234-1234-123456789abc-87654321-4321-4321-4321";
      const names = {
        oldOrphan: `events.${orphan}-0123456789abcdef.log`,
        hashedOrphan: `events.${resolveThreadSegment("deleted")}.log.2`,
        unknown: "events.unrecognizable.segment.log.3",
        liveLegacy: "events.review-a.log.1",
        liveHashed: `events.${resolveThreadSegment(live)}.log`,
        global: "events._global.log.1",
        globalBase: "events.log",
      };
      const token = ["gh", "p_", "Z".repeat(30)].join("");
      const clean = '[2026-12-03T00:00:00.000Z] NTIVE: {"id":"keep"}\r\n';
      const secret = `[2026-12-03T00:00:00.000Z] NTIVE: {"text":"check ${token}"}\n`;
      const contents = clean + secret + clean;
      for (const [key, name] of Object.entries(names)) {
        yield* fs.writeFileString(path.join(dir, name), key === "liveHashed" ? clean : contents);
      }

      const start = () => makeEventNdjsonLogStore(base, { loadThreadIds: Effect.succeed([live]) });
      const store = yield* start();
      for (const name of [names.oldOrphan, names.hashedOrphan, names.unknown]) {
        assert.isFalse(yield* fs.exists(path.join(dir, name)), name);
      }
      const read = (name: string) => fs.readFileString(path.join(dir, name));
      assert.strictEqual(yield* read(names.liveLegacy), contents.replace(token, "[redacted]"));
      assert.strictEqual(yield* read(names.liveHashed), clean);
      assert.strictEqual(yield* read(names.global), contents);
      assert.strictEqual(yield* read(names.globalBase), contents);
      yield* store.close();

      yield* fs.writeFileString(path.join(dir, names.liveLegacy), contents);
      const restarted = yield* start();
      assert.strictEqual(yield* read(names.liveLegacy), contents);
      yield* restarted.deleteThread(live);
      assert.isFalse(yield* fs.exists(path.join(dir, names.liveLegacy)));
      assert.isFalse(yield* fs.exists(path.join(dir, names.liveHashed)));
      yield* restarted.close();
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

  it.effect("scrubs a retained log when company patterns become available or change", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped();
      const thread = ThreadId.make("company-review");
      const file = path.join(dir, "events." + resolveThreadSegment(thread) + ".log");
      const first = ["company", "-fixture-", "X".repeat(12)].join("");
      const second = ["company", "-fixture-", "Y".repeat(12)].join("");
      const content = first + "\n" + second + "\n";
      const compile = (pattern: string) =>
        compileSecretPatterns([{ id: "company", pattern, ignoreCase: false }]);
      let scanner: ReturnType<typeof compile> | undefined;
      const policy = yield* LocalSecretPolicy;
      policy.register(() => scanner);
      yield* fs.writeFileString(file, content);
      const store = yield* makeEventNdjsonLogStore(path.join(dir, "events.log"), {
        loadThreadIds: Effect.succeed([thread]),
      });
      yield* Effect.addFinalizer(() => store.close());
      assert.strictEqual(yield* fs.readFileString(file), content);

      const { scrubCurrentPolicy } = yield* ProviderLogCleanup;
      scanner = compile(first);
      yield* scrubCurrentPolicy;
      assert.strictEqual(yield* fs.readFileString(file), "[redacted]\n" + second + "\n");
      scanner = compile(second);
      yield* scrubCurrentPolicy;
      assert.strictEqual(yield* fs.readFileString(file), "[redacted]\n[redacted]\n");
    }).pipe(Effect.provide([LocalSecretPolicy.layer, ProviderLogCleanup.layer]), Effect.scoped),
  );
});
