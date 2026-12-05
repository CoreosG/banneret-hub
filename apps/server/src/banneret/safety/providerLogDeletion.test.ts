import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  EventId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2AppThread,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as EventStore from "../../orchestration-v2/EventStore.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as Sqlite from "../../persistence/Sqlite.ts";
import type { EventNdjsonLogStore } from "../../provider/EventNdjsonLogger.ts";
import { makePrivateEventNdjsonLogStore } from "./providerEventLoggerSetup.ts";
import { ProviderLogCleanup } from "./providerLogFiles.ts";
import { resolveThreadSegment } from "./providerLogPaths.ts";

const layer = EventSink.layer.pipe(
  Layer.provide(Layer.merge(EventStore.layer, ProjectionStore.layer)),
  Layer.provide(Sqlite.layerMemory),
  Layer.provideMerge(ProviderLogCleanup.layer),
  Layer.provideMerge(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
);

const trackDeletion = Effect.fnUntraced(function* (
  logs: EventNdjsonLogStore,
  threadId: ThreadId,
  otherThreadId: ThreadId,
) {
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

it.layer(layer)("provider log deletion", (it) => {
  it.effect("removes active and rotated logs when a thread deletion commits", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped();
      const logs = yield* makePrivateEventNdjsonLogStore(path.join(directory, "events.log"), {
        batchWindowMs: 0,
        maxBytes: 96,
      });
      yield* Effect.addFinalizer(() => logs.close());
      const sink = yield* EventSink.EventSinkV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("removed");
      const otherThreadId = ThreadId.make("retained");
      const instanceId = ProviderInstanceId.make("codex");
      const thread: OrchestrationV2AppThread = {
        id: threadId,
        projectId: ProjectId.make("log-test"),
        title: "Removed thread",
        createdBy: "user",
        creationSource: "web",
        providerInstanceId: instanceId,
        modelSelection: { instanceId, model: "test" },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        activeProviderThreadId: null,
        lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
        deletedAt: null,
        settledOverride: null,
        settledAt: null,
        snoozedUntil: null,
        snoozedAt: null,
        lastVisitedAt: null,
      };
      yield* sink.write({
        events: [
          {
            id: EventId.make("created"),
            type: "thread.created",
            threadId,
            occurredAt: now,
            payload: thread,
          },
        ],
      });
      const assertLogsDeleted = yield* trackDeletion(logs, threadId, otherThreadId);
      yield* sink.write({
        events: [
          {
            id: EventId.make("deleted"),
            type: "thread.deleted",
            threadId,
            occurredAt: now,
            payload: { ...thread, deletedAt: now },
          },
        ],
      });
      yield* assertLogsDeleted;
    }),
  );
});
