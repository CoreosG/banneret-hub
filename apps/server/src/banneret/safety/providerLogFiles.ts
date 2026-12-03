import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SynchronizedRef from "effect/SynchronizedRef";
import type { EventNdjsonLogStore, StoreState } from "../../provider/EventNdjsonLogger.ts";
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

type DeleteThread = EventNdjsonLogStore["deleteThread"];

function makeCleanup() {
  let cleanup: DeleteThread = () => Effect.void;
  return {
    register: (deleteThread: DeleteThread) => {
      cleanup = deleteThread;
    },
    deleteThread: (threadId: Parameters<DeleteThread>[0]) => cleanup(threadId),
  };
}

export class ProviderLogCleanup extends Context.Reference<ReturnType<typeof makeCleanup>>(
  "banneret/ProviderLogCleanup",
  { defaultValue: () => ({ register: () => {}, deleteThread: () => Effect.void }) },
) {
  static readonly layer = Layer.sync(this, makeCleanup);
}

export const layerPrivacy = Layer.merge(ProviderLogCleanup.layer, LocalSecretPolicy.layer);

export const registerCleanup = Effect.fnUntraced(function* (deleteThread: DeleteThread) {
  const cleanup = yield* ProviderLogCleanup;
  cleanup.register(deleteThread);
});

export const makeProviderLogPrivacy = Effect.fnUntraced(function* (
  stateRef: SynchronizedRef.SynchronizedRef<StoreState>,
  threadLogPath: (segment: string) => string | undefined,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const secrets = yield* LocalSecretPolicy;
  const deletedSegments = new Set<string>();

  const deleteSegment = Effect.fnUntraced(function* (segment: string) {
    const file = threadLogPath(segment);
    if (file === undefined) return;
    const directory = path.dirname(file);
    const filename = path.basename(file);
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

  return {
    deleteSegment,
    isDeleted: (segment: string) => deletedSegments.has(segment),
    wrapSerializer,
  };
});
