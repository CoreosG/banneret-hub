// @effect-diagnostics nodeBuiltinImport:off -- Serialize archive removal with the scrub's synchronous rename.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import type { OrchestrationV2StoredEvent, ThreadId } from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Clock from "effect/Clock";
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
  EventNdjsonLogDirectoryError,
  type PendingRecord,
} from "../../provider/EventNdjsonLogger.ts";
import { redactLaneBriefFields } from "../chat/LaneText.ts";
import { LocalSecretPolicy, REDACTED_JSON, redactSecretJson } from "./localSecretPolicy.ts";
import {
  mutateLogFile,
  providerLogBasename,
  replaceClosedLog,
  scrubPolicy,
  scrubProviderLogs,
} from "./providerLogScrub.ts";
import { providerLogPath, resolveThreadSegment } from "./providerLogPaths.ts";
import { builtInSecrets } from "./secretScan.ts";

export { rotatingSink } from "./providerLogSink.ts";

// Keep archive paths stable while the scrub reads them. Earlier numbered rotations
// retain their order, with .1 the newest among those files.
let nextArchive = 0;
const archiveName = (active: string, now: number) => {
  let archive: string;
  do {
    nextArchive = Math.max(now * 1_000, nextArchive + 1);
    archive = active + ".0" + nextArchive;
  } while (NodeFS.existsSync(archive));
  return archive;
};

const removeLog = (file: string) => mutateLogFile(() => NodeFS.rmSync(file, { force: true }));

const rotateProviderLog = Effect.fnUntraced(function* (file: string, maxFiles: number) {
  const now = yield* Clock.currentTimeMillis;
  yield* mutateLogFile(() => {
    const directory = NodePath.dirname(file);
    const basename = NodePath.basename(file);
    NodeFS.renameSync(file, archiveName(file, now));
    const rank = (name: string) => {
      const suffix = name.slice(basename.length + 1);
      return suffix.startsWith("0") ? Number(suffix) : -Number(suffix);
    };
    const archives = NodeFS.readdirSync(directory)
      .filter(
        (name) => name.startsWith(basename + ".") && /^\d+$/.test(name.slice(basename.length + 1)),
      )
      .sort((a, b) => rank(b) - rank(a));
    for (const name of archives.slice(maxFiles))
      NodeFS.rmSync(NodePath.join(directory, name), { force: true });
  });
});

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
      yield* removeLog(path.join(directory, name));
    }
  }
});

export type ReadThreadIds = Effect.Effect<readonly string[], SqlError>;

export interface Options {
  readonly loadThreadIds?: ReadThreadIds;
}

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

const reconcileThreadLogs = Effect.fn("ProviderLogCleanup.reconcile")(function* (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  directory: string,
  prefix: string,
  readThreadIds: ReadThreadIds,
) {
  const global = prefix + resolveThreadSegment(null) + ".log";
  const entries = (yield* fs.readDirectory(directory)).flatMap((name) => {
    const basename = providerLogBasename(name, prefix);
    return basename === undefined ? [] : [{ name, basename }];
  });
  if (entries.length === 0) return;
  const live = new Set(
    (yield* readThreadIds).map((id) => prefix + resolveThreadSegment(id) + ".log"),
  );
  live.add(global);

  for (const { name, basename } of entries) {
    const file = path.join(directory, name);
    const info = yield* fs.lstat(file);
    if (info.type !== "Directory" && (!live.has(basename) || info.type !== "File")) {
      yield* fs.remove(file, { force: true });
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

type Flush = (timerFired: boolean, close: boolean) => Effect.Effect<void>;
type SerializeEvent = (value: unknown) => Effect.Effect<string | undefined>;

interface LogPrivacy {
  readonly deleteThread: DeleteThread;
  readonly register: (flush: Flush) => void;
  readonly providerLogPath: typeof providerLogPath;
  readonly rotate: (file: string, maxFiles: number) => Effect.Effect<void, Error> | undefined;
  readonly writer: (
    threadId: ThreadId | null,
    serialize: SerializeEvent,
  ) => {
    readonly segment: string;
    readonly serialize: SerializeEvent;
    readonly isBlocked: () => boolean;
  };
}

interface LogBuffers {
  readonly pending: readonly PendingRecord[];
  readonly pendingBytes: number;
  readonly sinks: ReadonlyMap<string, unknown>;
  readonly writtenSinceRetention: ReadonlySet<string>;
}

export const make = Effect.fnUntraced(function* <State extends LogBuffers>(
  stateRef: SynchronizedRef.SynchronizedRef<State>,
  directory: string,
  prefix: string,
  { privacy }: { readonly privacy?: Options },
): Effect.fn.Return<
  LogPrivacy | undefined,
  EventNdjsonLogDirectoryError,
  FileSystem.FileSystem | Path.Path
> {
  if (!privacy) return;
  const { loadThreadIds: readThreadIds } = privacy;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const initializationError = (cause: unknown) =>
    new EventNdjsonLogDirectoryError({ directory, cause });
  if (readThreadIds) {
    yield* reconcileThreadLogs(fs, path, directory, prefix, readThreadIds).pipe(
      Effect.mapError(initializationError),
    );
  }
  const secrets = yield* LocalSecretPolicy;
  const deletedSegments = new Set<string>();

  type Policy = ReturnType<typeof scrubPolicy>;
  const wake = yield* Queue.sliding<Policy>(1);
  let requested: Policy | undefined;
  const requestScrub = Effect.sync(() => {
    const scanners = secrets.scanners();
    if (requested && scanners === undefined) return;
    const policy = scrubPolicy((scanners ?? []).filter((scanner) => scanner !== builtInSecrets));
    if (requested?.version === policy.version) return;
    requested = policy;
    Queue.offerUnsafe(wake, policy);
  });

  const rotateActiveLogs = SynchronizedRef.modifyEffect(stateRef, (state) =>
    Effect.gen(function* () {
      const result = yield* Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        const closed = [];
        for (const name of yield* fs.readDirectory(directory)) {
          const basename = providerLogBasename(name, prefix);
          if (!basename) continue;
          if (name !== basename) {
            closed.push(name);
            continue;
          }
          const active = path.join(directory, name);
          if ((yield* fs.lstat(active)).type !== "File") continue;
          const archive = archiveName(active, now);
          yield* fs.rename(active, archive);
          closed.push(path.basename(archive));
        }
        return closed;
      }).pipe(Effect.result);
      return [result, { ...state, sinks: new Map() }] as const;
    }),
  ).pipe(Effect.flatMap(Effect.fromResult), Effect.uninterruptible);

  const runScrub = Effect.fnUntraced(function* (flush: Flush) {
    const policy = yield* Queue.take(wake);
    const isCurrent = () => requested === policy;
    yield* flush(false, false);
    if (!isCurrent()) return;
    let snapshot: readonly string[] | undefined;
    while (isCurrent()) {
      const completed = yield* Effect.gen(function* () {
        snapshot ??= yield* rotateActiveLogs;
        const result = yield* scrubProviderLogs(
          directory,
          prefix,
          policy,
          replaceClosedLog,
          isCurrent,
          snapshot,
        );
        return result.failed === 0;
      }).pipe(
        Effect.catch(() =>
          Effect.logWarning("Could not run provider log scrub").pipe(Effect.as(false)),
        ),
      );
      if (!isCurrent() || completed) return;
      yield* Effect.sleep("30 seconds");
    }
  });

  const deleteThread = Effect.fnUntraced(function* (segment: Parameters<DeleteThread>[0]) {
    const filename = path.basename(providerLogPath(directory, prefix, segment));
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

  const writer = (
    threadId: ThreadId | null,
    serialize: (value: unknown) => Effect.Effect<string | undefined>,
  ) => {
    const scanners = secrets.scanners();
    const segment = threadId ?? "";
    return {
      segment,
      serialize: (value: unknown) =>
        serialize(value).pipe(
          Effect.map((json) =>
            json === undefined ? undefined : (redactSecretJson(json, scanners) ?? REDACTED_JSON),
          ),
        ),
      isBlocked: () => {
        if (deletedSegments.has(segment)) return true;
        const current = secrets.scanners();
        return current === undefined
          ? scanners !== undefined
          : scanners?.length !== current.length ||
              !scanners.every((scanner) => current.includes(scanner));
      },
    };
  };

  const cleanup = yield* ProviderLogCleanup;
  return {
    deleteThread,
    register: (flush) => {
      const scrub = runScrub(flush).pipe(
        Effect.forever,
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
      );
      cleanup.register(
        deleteThread,
        readThreadIds ? requestScrub : Effect.void,
        readThreadIds ? requestScrub.pipe(Effect.andThen(scrub)) : Effect.void,
      );
    },
    providerLogPath,
    rotate: (file: string, maxFiles: number) =>
      readThreadIds ? rotateProviderLog(file, maxFiles) : undefined,
    writer,
  };
});

export const prepareEvent = (
  privacy: LogPrivacy | undefined,
  serializeEvent: SerializeEvent,
  resolveThreadSegment: (threadId: ThreadId | null) => string,
  flush: Flush,
) => {
  privacy?.register(flush);
  return (threadId: ThreadId | null) => {
    const writer = privacy?.writer(threadId, serializeEvent);
    return writer
      ? {
          serializeEvent: writer.serialize,
          resolveThreadSegment: () => writer.segment,
          isBlocked: writer.isBlocked,
        }
      : {
          serializeEvent: (value: unknown) => serializeEvent(redactLaneBriefFields(value)),
          resolveThreadSegment,
          isBlocked: () => false,
        };
  };
};

export const deleteThreadOf = (privacy: LogPrivacy | undefined): DeleteThread =>
  privacy?.deleteThread ?? (() => Effect.void);
