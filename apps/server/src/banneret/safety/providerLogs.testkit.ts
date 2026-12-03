import type { ThreadId } from "@t3tools/contracts";
import { assert } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { ServerConfig } from "../../config.ts";
import {
  makeEventNdjsonLogStore,
  type EventNdjsonLogStore,
} from "../../provider/EventNdjsonLogger.ts";
import { ProviderLogCleanup, registerCleanup } from "./providerLogFiles.ts";

const TestProviderLogs = Context.Service<EventNdjsonLogStore>("TestProviderLogs");

export const layer = Layer.effectContext(
  Effect.gen(function* () {
    const { providerEventLogPath } = yield* ServerConfig;
    const store = yield* makeEventNdjsonLogStore(providerEventLogPath, { batchWindowMs: 0 });
    yield* Effect.addFinalizer(() => store.close());
    yield* registerCleanup(store.deleteThread);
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
  yield* native.write({ type: "test" }, threadId);
  yield* native.write({ type: "test" }, otherThreadId);
  const files = yield* fs.readDirectory(dir);
  const deletedLog = `events.${threadId.replaceAll(":", "-")}.log`;
  assert.include(files, deletedLog);

  return Effect.gen(function* () {
    yield* native.write({ type: "late event" }, threadId);
    assert.sameMembers(
      yield* fs.readDirectory(dir),
      files.filter((name) => name !== deletedLog),
    );
  });
});
