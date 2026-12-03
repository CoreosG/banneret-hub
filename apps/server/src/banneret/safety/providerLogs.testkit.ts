import type { ThreadId } from "@t3tools/contracts";
import { assert } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { ServerConfig } from "../../config.ts";
import type { EventNdjsonLogStore } from "../../provider/EventNdjsonLogger.ts";
import { makePrivateEventNdjsonLogStore } from "./providerEventLoggerSetup.ts";
import { resolveThreadSegment } from "./providerLogPaths.ts";
import { ProviderLogCleanup } from "./providerLogFiles.ts";

const TestProviderLogs = Context.Service<EventNdjsonLogStore>("TestProviderLogs");

export const layer = Layer.effectContext(
  Effect.gen(function* () {
    const { providerEventLogPath } = yield* ServerConfig;
    const store = yield* makePrivateEventNdjsonLogStore(providerEventLogPath, {
      batchWindowMs: 0,
      maxBytes: 96,
    });
    yield* Effect.addFinalizer(() => store.close());
    return Context.make(TestProviderLogs, store);
  }),
).pipe(Layer.provideMerge(ProviderLogCleanup.layer));

export const trackDeletion = Effect.fnUntraced(function* (
  threadId: ThreadId,
  otherThreadId: ThreadId,
) {
  const logs = yield* TestProviderLogs;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = path.dirname(logs.filePath);
  const native = logs.logger("native");
  for (let index = 0; index < 3; index++) yield* native.write({ type: "test" }, threadId);
  yield* native.write({ type: "test" }, otherThreadId);
  const files = yield* fs.readDirectory(dir);
  const deletedLog = `events.${resolveThreadSegment(threadId)}.log`;
  assert.include(files, deletedLog);
  assert.include(files, deletedLog + ".1");

  return Effect.gen(function* () {
    yield* native.write({ type: "late event" }, threadId);
    assert.sameMembers(
      yield* fs.readDirectory(dir),
      files.filter((name) => name !== deletedLog && !name.startsWith(deletedLog + ".")),
    );
  });
});
