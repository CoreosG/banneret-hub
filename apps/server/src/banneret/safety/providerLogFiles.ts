// @effect-diagnostics nodeBuiltinImport:off -- The old filename hash must match the original writer.
import * as NodeCrypto from "node:crypto";
import type { ThreadId } from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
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
import {
  LocalSecretPolicy,
  REDACTED,
  REDACTED_JSON,
  redactSecretJson,
  redactSecretText,
} from "./localSecretPolicy.ts";
import { builtInSecrets, type SecretScanner } from "./secretScan.ts";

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

function threadLogBasename(name: string, prefix: string): string | undefined {
  if (!name.startsWith(prefix)) return;
  const match = /^(.*)\.log(?:\.\d+)?$/s.exec(name.slice(prefix.length));
  if (match && match[1] !== "_global") return prefix + match[1] + ".log";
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

function maskLine(line: string, scanners: readonly SecretScanner[]): string {
  const header = /^\[[^\]]+\] (?:NTIVE|CANON|ORCH): /.exec(line)?.[0];
  if (header) {
    try {
      line = header + (redactSecretJson(line.slice(header.length), scanners) ?? REDACTED_JSON);
    } catch {
      // A partial record can remain after an interrupted write.
    }
  }
  return redactSecretText(line, scanners) ?? REDACTED;
}

const scrubFiles = Effect.fn("ProviderLogCleanup.scrub")(function* (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  directory: string,
  prefix: string,
  scanners: readonly SecretScanner[],
  changed: Set<string>,
) {
  for (const name of yield* fs.readDirectory(directory)) {
    const basename = threadLogBasename(name, prefix);
    if (basename === undefined) continue;
    const filePath = path.join(directory, name);
    if ((yield* fs.lstat(filePath)).type !== "File") continue;
    const original = yield* fs.readFileString(filePath);
    const masked = original.replace(/[^\r\n]+/g, (line) => maskLine(line, scanners));
    if (masked === original) continue;
    if (name === basename) changed.add(basename);
    yield* writeFileStringAtomically({ filePath, contents: masked });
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
  let scrubCurrentPolicy = Effect.void;
  return {
    register: (deleteThread: DeleteThread, scrub: Effect.Effect<void>) => {
      cleanup = deleteThread;
      scrubCurrentPolicy = scrub;
    },
    deleteThread: ((threadId) => cleanup(threadId)) satisfies DeleteThread,
    scrubCurrentPolicy: Effect.suspend(() => scrubCurrentPolicy),
  };
}

export class ProviderLogCleanup extends Context.Reference<ReturnType<typeof makeCleanup>>(
  "banneret/ProviderLogCleanup",
  {
    defaultValue: () => ({
      register: () => {},
      deleteThread: () => Effect.void,
      scrubCurrentPolicy: Effect.void,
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

  const versions = new Map<string, string>();
  const scrub = Effect.fn("ProviderLogCleanup.scrubVersion")(function* (
    kind: "built-in" | "company",
    scanners: readonly SecretScanner[],
    changed: Set<string>,
  ) {
    if (scanners.length === 0) return;
    const version =
      "1:" +
      scanners
        .map((scanner) => scanner.version)
        .toSorted()
        .join(",");
    if (versions.get(kind) === version) return;
    const filePath = path.join(directory, prefix + "scrub-" + kind);
    const saved = yield* fs.readFileString(filePath).pipe(
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.succeed(""),
      ),
    );
    if (saved !== version) {
      yield* scrubFiles(fs, path, directory, prefix, scanners, changed);
      yield* writeFileStringAtomically({ filePath, contents: version });
    }
    versions.set(kind, version);
  });
  const companyScanners = () =>
    (secrets.scanners() ?? []).filter((scanner) => scanner !== builtInSecrets);
  if (readThreadIds) {
    yield* scrub("built-in", [builtInSecrets], new Set()).pipe(
      Effect.mapError(initializationError),
    );
    yield* scrub("company", companyScanners(), new Set()).pipe(
      Effect.mapError(initializationError),
    );
  }
  const scrubCurrentPolicy = readThreadIds
    ? SynchronizedRef.updateEffect(stateRef, (state) =>
        Effect.gen(function* () {
          if (state.closed) return state;
          const changed = new Set<string>();
          yield* scrub("company", companyScanners(), changed).pipe(
            Effect.catch(() => Effect.logWarning("Could not scrub provider event logs")),
          );
          if (changed.size === 0) return state;
          const sinks = new Map(state.sinks);
          for (const segment of sinks.keys()) {
            if (changed.has(path.basename(threadLogPath(directory, prefix, segment)))) {
              sinks.delete(segment);
            }
          }
          return { ...state, sinks };
        }),
      ).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
        Effect.uninterruptible,
        Effect.asVoid,
      )
    : Effect.void;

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
    return (value: unknown) =>
      serialize(value).pipe(
        Effect.map((json) =>
          json === undefined ? undefined : (redactSecretJson(json, scanners) ?? REDACTED_JSON),
        ),
      );
  };

  const cleanup = yield* ProviderLogCleanup;
  cleanup.register(deleteThread, scrubCurrentPolicy);
  return {
    deleteThread,
    isDeleted: (segment: string) => deletedSegments.has(segment),
    wrapSerializer,
  };
});
