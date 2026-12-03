import type { ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SynchronizedRef from "effect/SynchronizedRef";
import { EventNdjsonLogDirectoryError, type StoreState } from "../../provider/EventNdjsonLogger.ts";
import { LocalSecretPolicy, REDACTED_JSON, redactSecretJson } from "./localSecretPolicy.ts";

const removeLogFiles = Effect.fnUntraced(function* (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  directory: string,
  filename: string,
) {
  const names = yield* fs.readDirectory(directory).pipe(
    Effect.catchIf(
      (error) => error.reason._tag === "NotFound",
      () => Effect.succeed([]),
    ),
  );
  for (const name of names) {
    if (
      name === filename ||
      (name.startsWith(filename + ".") && /^\d+$/.test(name.slice(filename.length + 1)))
    ) {
      yield* fs.remove(path.join(directory, name), { force: true });
    }
  }
});

const removeUnhashedThreadLogs = Effect.fnUntraced(function* (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  directory: string,
  prefix: string,
) {
  for (const name of yield* fs.readDirectory(directory)) {
    if (!name.startsWith(prefix)) continue;
    const segment = /^([a-z0-9_-]+)\.log(?:\.\d+)?$/.exec(name.slice(prefix.length))?.[1];
    if (segment && segment !== "_global" && !/-[a-f0-9]{16}$/.test(segment)) {
      yield* fs.remove(path.join(directory, name), { force: true });
    }
  }
});

type DeleteThread = (threadId: ThreadId) => Effect.Effect<void, Error>;

class ProviderLogCleanupUnavailable extends Schema.TaggedError<ProviderLogCleanupUnavailable>()(
  "ProviderLogCleanupUnavailable",
  { message: Schema.String },
) {}

function makeCleanup() {
  let cleanup: DeleteThread = () =>
    Effect.fail(
      new ProviderLogCleanupUnavailable({
        message: "Provider event logs could not be deleted because the log store is unavailable.",
      }),
    );
  return {
    register: (deleteThread: DeleteThread) => {
      cleanup = deleteThread;
    },
    deleteThread: ((threadId) => cleanup(threadId)) satisfies DeleteThread,
  };
}

export class ProviderLogCleanup extends Context.Reference<ReturnType<typeof makeCleanup>>(
  "banneret/ProviderLogCleanup",
  { defaultValue: () => ({ register: () => {}, deleteThread: () => Effect.void }) },
) {
  static readonly layer = Layer.sync(this, makeCleanup);
}

export const layerPrivacy = Layer.merge(ProviderLogCleanup.layer, LocalSecretPolicy.layer);

export const deleteProviderLogs = (threadId: Parameters<DeleteThread>[0]) =>
  Effect.flatMap(ProviderLogCleanup, (cleanup) => cleanup.deleteThread(threadId));

export const makeProviderLogPrivacy = Effect.fnUntraced(function* (
  stateRef: SynchronizedRef.SynchronizedRef<StoreState>,
  directory: string,
  prefix: string,
  threadLogPath: (directory: string, prefix: string, segment: string) => string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* removeUnhashedThreadLogs(fs, path, directory, prefix).pipe(
    Effect.mapError((cause) => new EventNdjsonLogDirectoryError({ directory, cause })),
  );
  const secrets = yield* LocalSecretPolicy;
  const deletedSegments = new Set<string>();

  const deleteThread = Effect.fnUntraced(function* (segment: Parameters<DeleteThread>[0]) {
    const filename = path.basename(threadLogPath(directory, prefix, segment));
    yield* SynchronizedRef.modifyEffect(stateRef, (state) =>
      Effect.gen(function* () {
        deletedSegments.add(segment);
        const pending = state.pending.filter((record) => record.threadSegment !== segment);
        const sinks = new Map(state.sinks);
        sinks.delete(segment);
        const writtenSinceRetention = new Set(state.writtenSinceRetention);
        writtenSinceRetention.delete(segment);

        const removed = yield* removeLogFiles(fs, path, directory, filename).pipe(Effect.result);
        return [
          removed,
          {
            ...state,
            pending,
            pendingBytes: pending.reduce((total, record) => total + record.bytes, 0),
            sinks,
            writtenSinceRetention,
          },
        ] as const;
      }),
    ).pipe(Effect.flatMap(Effect.fromResult), Effect.uninterruptible);
  });

  const wrapSerializer = (serialize: (value: unknown) => Effect.Effect<string | undefined>) => {
    const scanners = secrets.scanners();
    return (value: unknown) =>
      serialize(value).pipe(
        Effect.map((json) =>
          json === undefined ? undefined : (redactSecretJson(json, scanners) ?? REDACTED_JSON),
        ),
      );
  };

  const cleanup = yield* ProviderLogCleanup;
  cleanup.register(deleteThread);
  return {
    deleteThread,
    isDeleted: (segment: string) => deletedSegments.has(segment),
    wrapSerializer,
  };
});
