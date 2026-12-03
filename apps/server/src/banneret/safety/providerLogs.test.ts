// @effect-diagnostics nodeBuiltinImport:off -- Measure the live Node event loop during the scrub.
import * as NodePerfHooks from "node:perf_hooks";
import { ThreadId } from "@t3tools/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Logger from "effect/Logger";
import * as Queue from "effect/Queue";
import * as Path from "effect/Path";
import { scrubPolicy, scrubProviderLogs } from "./providerLogScrub.ts";
import { ProviderLogCleanup } from "./providerLogFiles.ts";
import { LocalSecretPolicy } from "./localSecretPolicy.ts";
import { compileSecretPatterns } from "./secretScan.ts";
import { makeEventNdjsonLogStore, resolveThreadSegment } from "../../provider/EventNdjsonLogger.ts";

const watchScrub = Effect.gen(function* () {
  const cleanup = yield* ProviderLogCleanup;
  const messages = yield* Queue.unbounded<string>();
  const logger = Logger.make(({ message }) => {
    const first = Array.isArray(message) ? message[0] : message;
    if (typeof first === "string" && first.startsWith("Provider log scrub")) {
      Queue.offerUnsafe(messages, first);
    }
  });
  const wait = (expected: string) =>
    Queue.take(messages).pipe(Effect.repeat({ until: (message) => message === expected }));
  yield* cleanup.runScrub.pipe(
    Effect.provide(Logger.layer([logger], { mergeWithExisting: false })),
    Effect.forkScoped,
  );
  return {
    request: cleanup.requestScrub,
    started: wait("Provider log scrub started"),
    finished: wait("Provider log scrub finished"),
  };
});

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

  it.effect(
    "reconciles old and hashed logs on startup and rescans files whose identity changes",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped();
        const base = path.join(dir, "events.log");
        const live = ThreadId.make("review-a");
        const orphan =
          "thread-project-12345678-1234-1234-1234-123456789abc-87654321-4321-4321-4321";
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

        const start = () =>
          makeEventNdjsonLogStore(base, { loadThreadIds: Effect.succeed([live]) });
        const store = yield* start();
        for (const name of [names.oldOrphan, names.hashedOrphan, names.unknown]) {
          assert.isFalse(yield* fs.exists(path.join(dir, name)), name);
        }
        const read = (name: string) => fs.readFileString(path.join(dir, name));
        assert.strictEqual(yield* read(names.liveLegacy), contents);
        const scrub = yield* watchScrub;
        yield* scrub.finished;
        assert.strictEqual(yield* read(names.liveLegacy), contents.replace(token, "[redacted]"));
        assert.strictEqual(yield* read(names.liveHashed), clean);
        assert.strictEqual(yield* read(names.global), contents);
        assert.strictEqual(yield* read(names.globalBase), contents);
        yield* store.close();

        yield* fs.writeFileString(path.join(dir, names.liveLegacy), contents);
        const restarted = yield* start();
        const resumed = yield* watchScrub;
        yield* resumed.finished;
        assert.strictEqual(yield* read(names.liveLegacy), contents.replace(token, "[redacted]"));
        yield* restarted.deleteThread(live);
        assert.isFalse(yield* fs.exists(path.join(dir, names.liveLegacy)));
        assert.isFalse(yield* fs.exists(path.join(dir, names.liveHashed)));
        yield* restarted.close();
      }).pipe(Effect.provide(ProviderLogCleanup.layer), Effect.scoped),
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

  it.effect("resumes a stopped pass using completed file identities and rescans a new policy", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped();
      const first = "company-fixture-first";
      const second = "company-fixture-second";
      const compile = (pattern: string) =>
        compileSecretPatterns([{ id: "company", pattern, ignoreCase: false }]);
      for (const name of ["events.one.log", "events.two.log.1"]) {
        yield* fs.writeFileString(path.join(dir, name), first + "\n" + second + "\n");
      }
      const secondSwap = yield* Deferred.make<{ first: string; unfinished: string }>();
      const pass = (pattern: string, hold = false) => {
        let firstFile: string | undefined;
        return scrubProviderLogs(
          dir,
          "events.",
          scrubPolicy([compile(pattern)]),
          (input) =>
            Effect.gen(function* () {
              if (hold && firstFile !== undefined) {
                yield* Deferred.succeed(secondSwap, { first: firstFile, unfinished: input.file });
                return yield* Effect.never;
              }
              yield* fs.rename(input.temporary, input.file);
              firstFile = input.file;
              return true;
            }),
          () => true,
        );
      };
      const interrupted = yield* pass(first, true).pipe(Effect.forkScoped);
      const files = yield* Deferred.await(secondSwap);
      yield* Fiber.interrupt(interrupted);
      const before = yield* fs.stat(files.first);
      const rotated = files.first.replace(/\.log(?:\.\d+)?$/, ".log.5");
      yield* fs.rename(files.first, rotated);
      assert.strictEqual(yield* fs.readFileString(files.unfinished), first + "\n" + second + "\n");

      assert.include(yield* pass(first), { completed: 1, skipped: 1 });
      assert.deepEqual((yield* fs.stat(rotated)).ino, before.ino);
      assert.strictEqual(
        yield* fs.readFileString(files.unfinished),
        "[redacted]\n" + second + "\n",
      );

      assert.include(yield* pass(second), { completed: 2, skipped: 0 });
      assert.strictEqual(yield* fs.readFileString(rotated), "[redacted]\n[redacted]\n");
      assert.strictEqual(yield* fs.readFileString(files.unfinished), "[redacted]\n[redacted]\n");
    }).pipe(Effect.scoped),
  );

  it.effect(
    "queues runtime policy changes and leaves provider writes and the event loop responsive",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped();
        const thread = ThreadId.make("company-review");
        const file = path.join(dir, "events." + resolveThreadSegment(thread) + ".log");
        const content = "company-fixture-first";
        let scanner: ReturnType<typeof compileSecretPatterns> | null = null;
        const policy = yield* LocalSecretPolicy;
        policy.register(() => scanner);
        const store = yield* makeEventNdjsonLogStore(path.join(dir, "events.log"), {
          batchWindowMs: 0,
          loadThreadIds: Effect.succeed([thread]),
        });
        yield* Effect.addFinalizer(() => store.close());
        const scrub = yield* watchScrub;
        yield* scrub.finished;

        const record =
          "[2026-12-03T00:00:00.000Z] NTIVE: " +
          JSON.stringify({ text: content + "a".repeat(12_000) }) +
          "\n";
        yield* fs.writeFileString(file, record.repeat(96));
        scanner = compileSecretPatterns([{ id: "company", pattern: content, ignoreCase: false }]);
        const delay = NodePerfHooks.monitorEventLoopDelay({ resolution: 5 });
        yield* Effect.acquireRelease(
          Effect.sync(() => delay.enable()),
          () =>
            Effect.sync(() => {
              delay.disable();
            }),
        );
        const queuedAt = NodePerfHooks.performance.now();
        yield* scrub.request;
        assert.isBelow(NodePerfHooks.performance.now() - queuedAt, 100);
        yield* scrub.started;
        const writeAt = NodePerfHooks.performance.now();
        yield* store.logger("native").write({ text: "live write" }, thread);
        const writeMs = NodePerfHooks.performance.now() - writeAt;
        assert.isBelow(writeMs, 100);
        assert.include(yield* fs.readFileString(file), content);
        yield* scrub.finished;
        const maxDelayMs = delay.max / 1e6;
        yield* Effect.logInfo("Runtime provider scrub", { writeMs, maxDelayMs });
        assert.isAbove(maxDelayMs, 0);
        assert.isBelow(maxDelayMs, 100);
        const masked = yield* fs.readFileString(file);
        assert.notInclude(masked, content);
        assert.include(masked, "live write");
      }).pipe(Effect.provide([LocalSecretPolicy.layer, ProviderLogCleanup.layer]), Effect.scoped),
  );
});
