// @effect-diagnostics nodeBuiltinImport:off -- The old filename hash must match the original writer.
import * as NodeCrypto from "node:crypto";
import type { OrchestrationV2StoredEvent, ThreadId } from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as SynchronizedRef from "effect/SynchronizedRef";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";
import {
  ATTACHMENT_ID_THREAD_SEGMENT_MAX_CHARS,
  toSafeThreadAttachmentSegment,
} from "../../attachmentStore.ts";
import {
  EventNdjsonLogDirectoryError,
  resolveThreadSegment,
  type StoreState,
} from "../../provider/EventNdjsonLogger.ts";
import { LocalSecretPolicy, REDACTED_JSON, redactSecretJson } from "./localSecretPolicy.ts";
import {
  fileIdentity,
  scrubPolicy,
  scrubProviderLogs,
  threadLogBasename,
} from "./providerLogScrub.ts";
import { builtInSecrets } from "./secretScan.ts";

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

export type ReadThreadIds = Effect.Effect<readonly string[], SqlError>;

// The provider layer comes up before the startup pass that imports V1 thread shells.
export const threadIdsReader = Effect.map(SqlClient.SqlClient, (sql) =>
  sql<{ readonly thread_id: string }>`
    SELECT thread_id FROM orchestration_v2_projection_threads WHERE deleted_at IS NULL
    UNION ALL
    SELECT old.thread_id FROM projection_threads AS old
    WHERE old.deleted_at IS NULL AND NOT EXISTS (
      SELECT 1 FROM orchestration_v2_projection_threads AS current
      WHERE current.thread_id = old.thread_id
    )
  `.pipe(
    NodeSqliteClient.readOnly,
    Effect.map((rows) => rows.map((row) => row.thread_id)),
  ),
);

function legacyThreadSegment(threadId: string): string | null {
  const segment = toSafeThreadAttachmentSegment(threadId);
  if (!segment || threadId.length <= ATTACHMENT_ID_THREAD_SEGMENT_MAX_CHARS) return segment;
  const suffix = NodeCrypto.createHash("sha256").update(threadId).digest("hex").slice(0, 16);
  return segment + "-" + suffix;
}

const reconcileThreadLogs = Effect.fn("ProviderLogCleanup.reconcile")(function* (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  directory: string,
  prefix: string,
  readThreadIds: ReadThreadIds,
) {
  const entries = (yield* fs.readDirectory(directory)).flatMap((name) => {
    const basename = threadLogBasename(name, prefix);
    return basename === undefined ? [] : [{ name, basename }];
  });
  const legacyFiles = new Map<string, Set<string>>();
  if (entries.length === 0) return legacyFiles;
  const owners = new Map<string, string | null>();
  for (const id of yield* readThreadIds) {
    for (const segment of [resolveThreadSegment(id), legacyThreadSegment(id)]) {
      if (!segment) continue;
      const basename = prefix + segment + ".log";
      owners.set(basename, owners.has(basename) && owners.get(basename) !== id ? null : id);
    }
  }

  for (const { name, basename } of entries) {
    const owner = owners.get(basename);
    const filePath = path.join(directory, name);
    const info = yield* fs.lstat(filePath);
    if (info.type === "Directory") continue;
    if (!owner || info.type !== "File") {
      yield* fs.remove(filePath, { force: true });
    } else if (basename !== prefix + resolveThreadSegment(owner) + ".log") {
      const owned = legacyFiles.get(owner) ?? new Set<string>();
      owned.add(basename);
      legacyFiles.set(owner, owned);
    }
  }
  return legacyFiles;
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
  let requestScrub = Effect.void;
  let runScrub = Effect.void;
  return {
    onCommitted: Effect.fnUntraced(function* (events: ReadonlyArray<OrchestrationV2StoredEvent>) {
      for (const { event } of events) {
        if (event.type === "thread.deleted") {
          yield* cleanup(event.threadId).pipe(
            Effect.catch(() => Effect.logWarning("Could not delete provider event logs")),
          );
        }
      }
    }),
    register: (
      deleteThread: DeleteThread,
      request: Effect.Effect<void>,
      run: Effect.Effect<void>,
    ) => {
      cleanup = deleteThread;
      requestScrub = request;
      runScrub = run;
    },
    deleteThread: ((threadId) => cleanup(threadId)) satisfies DeleteThread,
    requestScrub: Effect.suspend(() => requestScrub),
    runScrub: Effect.suspend(() => runScrub),
  };
}

export class ProviderLogCleanup extends Context.Reference<ReturnType<typeof makeCleanup>>(
  "banneret/ProviderLogCleanup",
  {
    defaultValue: () => ({
      onCommitted: () => Effect.void,
      register: () => {},
      deleteThread: () => Effect.void,
      requestScrub: Effect.void,
      runScrub: Effect.void,
    }),
  },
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
  readThreadIds: ReadThreadIds | undefined,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const initializationError = (cause: unknown) =>
    new EventNdjsonLogDirectoryError({ directory, cause });
  const legacyFiles = readThreadIds
    ? yield* reconcileThreadLogs(fs, path, directory, prefix, readThreadIds).pipe(
        Effect.mapError(initializationError),
      )
    : new Map<string, Set<string>>();
  const secrets = yield* LocalSecretPolicy;
  const deletedSegments = new Set<string>();

  const wake = yield* Queue.sliding<void>(1);
  let requested = scrubPolicy([]);
  let completedVersion: string | undefined;
  const requestScrub = Effect.sync(() => {
    requested = scrubPolicy(
      (secrets.scanners() ?? []).filter((scanner) => scanner !== builtInSecrets),
    );
    Queue.offerUnsafe(wake, undefined);
  });

  const runScrub = Effect.gen(function* () {
    yield* Queue.take(wake);
    const policy = requested;
    if (policy.version === completedVersion) return;
    const isCurrent = () => requested.version === policy.version;
    // Let already-admitted records reach disk through the normal writer before scanning.
    const pending = new Set((yield* SynchronizedRef.get(stateRef)).pending);
    while (
      isCurrent() &&
      (yield* SynchronizedRef.get(stateRef)).pending.some((record) => pending.has(record))
    ) {
      yield* Effect.sleep("100 millis");
    }
    while (isCurrent()) {
      const result = yield* scrubProviderLogs(
        directory,
        prefix,
        policy,
        ({ file, before, temporary, basename }) =>
          SynchronizedRef.modifyEffect(stateRef, (state) =>
            Effect.gen(function* () {
              if (state.closed || !isCurrent() || (yield* fileIdentity(fs, file)) !== before) {
                return [false, state] as const;
              }
              yield* fs.rename(temporary, file);
              if (path.basename(file) !== basename) return [true, state] as const;
              const sinks = new Map(state.sinks);
              for (const id of sinks.keys()) {
                if (path.basename(threadLogPath(directory, prefix, id)) === basename)
                  sinks.delete(id);
              }
              return [true, { ...state, sinks }] as const;
            }),
          ).pipe(Effect.uninterruptible),
        isCurrent,
      );
      if (!isCurrent()) return;
      if (!result.retry && result.failed === 0) {
        completedVersion = policy.version;
        return;
      }
      yield* Effect.sleep(result.failed > 0 ? "30 seconds" : "1 second");
    }
  }).pipe(
    Effect.catch(() => Effect.logWarning("Could not run provider log scrub")),
    Effect.forever,
    Effect.provideService(FileSystem.FileSystem, fs),
    Effect.provideService(Path.Path, path),
  );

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

        const removed = yield* Effect.forEach(
          [filename, ...(legacyFiles.get(segment) ?? [])],
          (name) => removeLogFiles(fs, path, directory, name),
          { discard: true },
        ).pipe(Effect.result);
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
    return {
      serializeEvent: (value: unknown) =>
        serialize(value).pipe(
          Effect.map((json) =>
            json === undefined ? undefined : (redactSecretJson(json, scanners) ?? REDACTED_JSON),
          ),
        ),
      isCurrentPolicy: () => {
        const current = secrets.scanners();
        return current === undefined
          ? scanners === undefined
          : scanners?.length === current.length &&
              scanners.every((scanner) => current.includes(scanner));
      },
    };
  };

  const cleanup = yield* ProviderLogCleanup;
  cleanup.register(
    deleteThread,
    readThreadIds ? requestScrub : Effect.void,
    readThreadIds ? requestScrub.pipe(Effect.andThen(runScrub)) : Effect.void,
  );
  return {
    deleteThread,
    isDeleted: (segment: string) => deletedSegments.has(segment),
    wrapSerializer,
  };
});
