// @effect-diagnostics nodeBuiltinImport:off -- Measure the live Node event loop during the scrub.
import * as NodePerfHooks from "node:perf_hooks";
import { ThreadId } from "@t3tools/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Console from "effect/Console";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Logger from "effect/Logger";
import * as Queue from "effect/Queue";
import * as Path from "effect/Path";
import publishedPatterns from "./patterns.json" with { type: "json" };
import { scrubPolicy, scrubProviderLogs } from "./providerLogScrub.ts";
import { ProviderLogCleanup } from "./providerLogFiles.ts";
import { LocalSecretPolicy } from "./localSecretPolicy.ts";
import { compileSecretPatterns } from "./secretScan.ts";
import { resolveThreadSegment } from "./providerLogPaths.ts";
import { makePrivateEventNdjsonLogStore } from "./providerEventLoggerSetup.ts";

const watchScrub = Effect.gen(function* () {
  const cleanup = yield* ProviderLogCleanup;
  const messages = yield* Queue.unbounded<{ name: string; details: unknown }>();
  const logger = Logger.make(({ message }) => {
    const [first, details] = Array.isArray(message) ? message : [message];
    if (typeof first === "string" && first.startsWith("Provider log scrub")) {
      Queue.offerUnsafe(messages, { name: first, details });
    }
  });
  const wait = (expected: string) =>
    Queue.take(messages).pipe(Effect.repeat({ until: (message) => message.name === expected }));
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
      const store = yield* makePrivateEventNdjsonLogStore(base, {
        maxBytes: 120,
        batchWindowMs: 0,
      });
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
      const store = yield* makePrivateEventNdjsonLogStore(path.join(dir, "events.log"), {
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
    "removes legacy logs even for live threads and masks the global log and rotations",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped();
        const live = ThreadId.make("review-a");
        const collision = ThreadId.make(resolveThreadSegment(live));
        const names = {
          oldOrphan: "events.old-orphan-0123456789abcdef.log",
          hashedOrphan: `events.${resolveThreadSegment("deleted")}.log.2`,
          unknown: "events.unrecognizable.segment.log.3",
          liveLegacy: "events.review-a.log.1",
          liveHashed: `events.${resolveThreadSegment(live)}.log`,
          global: "events._global.log.1",
          globalActive: "events._global.log",
        };
        const token = ["gh", "p_", "Z".repeat(30)].join("");
        const contents = `[2026-12-03T00:00:00.000Z] NTIVE: {"text":"check ${token}"}\n`;
        const read = (name: string) => fs.readFileString(path.join(dir, name));
        for (const name of Object.values(names))
          yield* fs.writeFileString(path.join(dir, name), contents);

        const store = yield* makePrivateEventNdjsonLogStore(
          path.join(dir, "events.log"),
          {},
          {
            loadThreadIds: Effect.succeed([live, collision]),
          },
        );
        yield* Effect.addFinalizer(() => store.close());
        for (const name of [names.oldOrphan, names.hashedOrphan, names.unknown]) {
          assert.isFalse(yield* fs.exists(path.join(dir, name)), name);
        }
        const scrub = yield* watchScrub;
        yield* scrub.finished;
        assert.strictEqual(yield* read(names.global), contents.replace(token, "[redacted]"));
        assert.isFalse(yield* fs.exists(path.join(dir, names.liveLegacy)));
        assert.isFalse(yield* fs.exists(path.join(dir, names.globalActive)));
        assert.isFalse(yield* fs.exists(path.join(dir, names.liveHashed)));
        const files = yield* fs.readDirectory(dir);
        const liveRotation = files.find((name) => name.startsWith(names.liveHashed + "."))!;
        const globalRotation = files.find(
          (name) => name.startsWith(names.globalActive + ".") && name !== names.global,
        )!;
        assert.strictEqual(yield* read(globalRotation), contents.replace(token, "[redacted]"));
        yield* store.deleteThread(collision);
        assert.strictEqual(yield* read(liveRotation), contents.replace(token, "[redacted]"));
        yield* store.deleteThread(live);
        assert.isFalse(yield* fs.exists(path.join(dir, liveRotation)));
      }).pipe(Effect.provide(ProviderLogCleanup.layer), Effect.scoped),
  );

  it.effect("reports cleanup failure when the log store could not initialize", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const temp = yield* fs.makeTempFileScoped();
      const init = yield* Effect.result(
        makePrivateEventNdjsonLogStore(path.join(temp, "events.log")),
      );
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
      for (const name of ["events.one.log.1", "events.two.log.1"]) {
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
      yield* fs.writeFileString(files.unfinished, second);
      assert.include(yield* pass(second), { completed: 1, skipped: 1 });
      assert.strictEqual(yield* fs.readFileString(files.unfinished), "[redacted]");
    }).pipe(Effect.scoped),
  );

  it.effect("invalidates checkpoints when the built-in pattern list changes", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped();
      const token = "new-built-in-fixture";
      const file = path.join(dir, "events.thread.log.1");
      yield* fs.writeFileString(file, token);
      const write = (input: { temporary: string; file: string }) =>
        fs.rename(input.temporary, input.file).pipe(Effect.as(true));
      const pass = (patterns: typeof publishedPatterns) => {
        const updated = compileSecretPatterns(patterns);
        return scrubProviderLogs(dir, "events.", scrubPolicy([], updated), write, () => true);
      };
      assert.include(yield* pass(publishedPatterns), { completed: 1 });
      assert.include(
        yield* pass([...publishedPatterns, { id: "fixture", pattern: token, ignoreCase: false }]),
        { completed: 1, skipped: 0 },
      );
      assert.strictEqual(yield* fs.readFileString(file), "[redacted]");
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
        const first = compileSecretPatterns([
          { id: "company", pattern: content, ignoreCase: false },
        ]);
        let scanner: ReturnType<typeof compileSecretPatterns> | null = first;
        const policy = yield* LocalSecretPolicy;
        policy.register(() => scanner);
        const store = yield* makePrivateEventNdjsonLogStore(
          path.join(dir, "events.log"),
          {
            batchWindowMs: 0,
          },
          { loadThreadIds: Effect.succeed([thread]) },
        );
        yield* Effect.addFinalizer(() => store.close());
        const scrub = yield* watchScrub;
        yield* scrub.finished;

        const record =
          "[2026-12-03T00:00:00.000Z] NTIVE: " +
          JSON.stringify({ text: content + "a".repeat(12_000) }) +
          "\n";
        yield* fs.writeFileString(file, record.repeat(96));
        scanner = null;
        yield* scrub.request;
        yield* scrub.finished;
        assert.include(
          yield* fs.readFileString(
            path.join(
              dir,
              (yield* fs.readDirectory(dir)).find((name) =>
                name.startsWith(path.basename(file) + "."),
              )!,
            ),
          ),
          content,
        );
        scanner = first;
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
        yield* scrub.finished;
        const maxDelayMs = delay.max / 1e6;
        yield* Console.log("Runtime provider scrub", { writeMs, maxDelayMs });
        assert.isAbove(maxDelayMs, 0);
        assert.isBelow(maxDelayMs, 100);
        assert.include(yield* fs.readFileString(file), "live write");
        for (const name of yield* fs.readDirectory(dir)) {
          if (name.startsWith(path.basename(file) + ".")) {
            assert.notInclude(yield* fs.readFileString(path.join(dir, name)), content);
          }
        }
      }).pipe(Effect.provide([LocalSecretPolicy.layer, ProviderLogCleanup.layer]), Effect.scoped),
  );
  it.effect(
    "runs the latest policy even when it supersedes a pass back to the last completed policy",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped();
        const thread = ThreadId.make("policy-cycle");
        const first = "first-company-fixture";
        const second = "second-company-fixture";
        const compile = (pattern: string) =>
          compileSecretPatterns([{ id: "company", pattern, ignoreCase: false }]);
        const a = compile(first);
        let policy = a;
        (yield* LocalSecretPolicy).register(() => policy);
        const store = yield* makePrivateEventNdjsonLogStore(
          path.join(dir, "events.log"),
          {},
          {
            loadThreadIds: Effect.succeed([thread]),
          },
        );
        yield* Effect.addFinalizer(() => store.close());
        const scrub = yield* watchScrub;
        yield* scrub.finished;
        const file = path.join(dir, `events.${resolveThreadSegment(thread)}.log.1`);
        yield* fs.writeFileString(file, first + "\n" + second + "\n");
        policy = compile(second);
        yield* scrub.request;
        yield* scrub.started;
        policy = a;
        yield* scrub.request;
        yield* scrub.finished;
        const latest = yield* scrub.finished;
        assert.include(latest.details, { total: 1, completed: 1 });
        assert.include(yield* fs.readFileString(file), "[redacted]\n");
        assert.notInclude(yield* fs.readFileString(file), first);
      }).pipe(Effect.provide([LocalSecretPolicy.layer, ProviderLogCleanup.layer]), Effect.scoped),
  );

  it.effect("finishes a pass while writes keep appending to the same active log", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped();
      const thread = ThreadId.make("busy");
      const base = path.join(dir, "events.log");
      const file = path.join(dir, "events." + resolveThreadSegment(thread) + ".log");
      const token = ["gh", "p_", "Z".repeat(30)].join("");
      const record = JSON.stringify({ text: token + " ".repeat(12_000) }) + "\n";
      yield* fs.writeFileString(file, record.repeat(96));
      const store = yield* makePrivateEventNdjsonLogStore(
        base,
        {
          batchWindowMs: 0,
        },
        { loadThreadIds: Effect.succeed([thread]) },
      );
      yield* Effect.addFinalizer(() => store.close());
      const scrub = yield* watchScrub;
      yield* scrub.started;
      const write = store.logger("native").write({ text: "live append" }, thread);
      yield* write;
      const activeInode = (yield* fs.stat(file)).ino;
      const startedAt = NodePerfHooks.performance.now();
      let writes = 0;
      const appends = yield* write.pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            writes++;
          }),
        ),
        Effect.forever,
        Effect.forkScoped,
      );
      const finished = yield* scrub.finished;
      yield* Fiber.interrupt(appends);
      yield* Console.log("Provider scrub under sustained appends", {
        writes,
        elapsedMs: NodePerfHooks.performance.now() - startedAt,
      });
      assert.isAbove(writes, 1);
      assert.include(finished.details, { total: 1, completed: 1, failed: 0 });
      assert.deepEqual((yield* fs.stat(file)).ino, activeInode);
      assert.notInclude(yield* fs.readFileString(file), token);
      for (const name of yield* fs.readDirectory(dir)) {
        if (name.startsWith(path.basename(file) + ".")) {
          assert.notInclude(yield* fs.readFileString(path.join(dir, name)), token);
        }
      }
    }).pipe(Effect.provide(ProviderLogCleanup.layer), Effect.scoped),
  );
});
