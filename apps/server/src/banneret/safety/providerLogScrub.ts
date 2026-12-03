// @effect-diagnostics nodeBuiltinImport:off -- Yield to Node's I/O loop between scanner chunks.
import * as NodeTimersPromises from "node:timers/promises";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import {
  REDACTED,
  REDACTED_JSON,
  redactSecretJsonSteps,
  redactSecretTextSteps,
} from "./localSecretPolicy.ts";
import { builtInSecrets, type SecretScanner } from "./secretScan.ts";

const READ_BYTES = 16 * 1024;
const MAX_APPEND_BYTES = 10 * 1024 * 1024;
const MAX_RECORD_LENGTH = 64 * 1024;
const POLICY_FORMAT = "2:";
const yieldToIO = Effect.promise(() => NodeTimersPromises.setImmediate());

export function threadLogBasename(name: string, prefix: string): string | undefined {
  if (!name.startsWith(prefix)) return;
  const match = /^(.*)\.log(?:\.\d+)?$/s.exec(name.slice(prefix.length));
  if (match && match[1] !== "_global") return prefix + match[1] + ".log";
}

function* maskLine(
  line: string,
  scanners: readonly SecretScanner[],
  shouldYield: () => boolean,
): Generator<void, string> {
  const header = /^\[[^\]]+\] (?:NTIVE|CANON|ORCH): /.exec(line)?.[0];
  if (header) {
    try {
      line =
        header +
        ((yield* redactSecretJsonSteps(line.slice(header.length), scanners, shouldYield)) ??
          REDACTED_JSON);
    } catch {
      // An interrupted write can leave a partial record.
    }
  }
  return (yield* redactSecretTextSteps(line, scanners, shouldYield)) ?? REDACTED;
}

function identity(info: FileSystem.File.Info): string {
  return [
    Option.getOrUndefined(info.ino),
    info.size,
    Option.getOrUndefined(info.mtime)?.getTime(),
    Option.getOrUndefined(info.birthtime)?.getTime(),
  ].join(":");
}

function ifMissing<A>(fallback: A) {
  return <B, R>(effect: Effect.Effect<B, PlatformError.PlatformError, R>) =>
    effect.pipe(
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.succeed(fallback),
      ),
    );
}

export const fileIdentity = (fs: FileSystem.FileSystem, file: string) =>
  fs.lstat(file).pipe(
    Effect.map((info) => (info.type === "File" ? identity(info) : undefined)),
    ifMissing(undefined),
  );

const rewrite = Effect.fnUntraced(function* (
  fs: FileSystem.FileSystem,
  file: string,
  before: string,
  temporary: string,
  scanners: readonly SecretScanner[],
  isCurrent: () => boolean,
) {
  const source = yield* fs.open(file, { flag: "r" });
  const stat = yield* source.stat;
  if (identity(stat) !== before) return "stale" as const;
  const target = yield* fs.open(temporary, { flag: "w", mode: 0o600 });
  const buffer = new Uint8Array(READ_BYTES);
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  const encoder = new TextEncoder();
  let remainder = "";
  let oversized = false;
  let changed = false;

  const take = (text: string) => {
    if (oversized) return;
    if (remainder.length + text.length <= MAX_RECORD_LENGTH) remainder += text;
    else {
      remainder = "";
      oversized = true;
    }
  };

  let deadline = 0;
  const shouldYield = () => performance.now() >= deadline;
  const record = Effect.fnUntraced(function* () {
    let safe = REDACTED;
    if (!oversized) {
      if (remainder === "") return "";
      const scan = maskLine(remainder, scanners, shouldYield);
      for (;;) {
        const next = scan.next();
        if (next.done) {
          safe = next.value;
          break;
        }
        yield* yieldToIO;
        deadline = performance.now() + 8;
      }
    }
    changed ||= oversized || safe !== remainder;
    remainder = "";
    oversized = false;
    return safe;
  });

  // Follow appends to this open file, bounded even if a writer never goes idle.
  const initialSize = Number(stat.size);
  let readBytes = 0;
  for (;;) {
    if (!isCurrent()) return "stale" as const;
    const count = yield* source.read(buffer);
    if (count === 0) break;
    readBytes += count;
    if (readBytes > initialSize + MAX_APPEND_BYTES) return "stale" as const;
    const text = decoder.decode(buffer.subarray(0, count), { stream: true });
    let start = 0;
    let output = "";
    deadline = performance.now() + 8;
    for (const match of text.matchAll(/[\r\n]/g)) {
      const end = match.index;
      take(text.slice(start, end));
      output += (yield* record()) + match[0];
      start = end + 1;
      if (shouldYield()) {
        yield* yieldToIO;
        deadline = performance.now() + 8;
      }
    }
    take(text.slice(start));
    if (output.length > 0) yield* target.writeAll(encoder.encode(output));
    yield* yieldToIO;
  }

  const end = yield* source.stat;
  const snapshot = identity(end);
  if (
    Number(end.size) !== readBytes ||
    readBytes < initialSize ||
    (readBytes === initialSize && snapshot !== before)
  )
    return "stale" as const;
  take(decoder.decode());
  deadline = performance.now() + 8;
  const last = yield* record();
  if (last !== "") yield* target.writeAll(encoder.encode(last));
  if (changed) yield* target.sync;
  return { changed, snapshot };
});

type Swap = (input: {
  file: string;
  before: string;
  temporary: string;
  basename: string;
}) => Effect.Effect<boolean, PlatformError.PlatformError>;

// The format version also covers scanner semantics and the record size limit.
export const scrubPolicy = (company: readonly SecretScanner[]) => {
  const scanners = [
    builtInSecrets,
    ...company.toSorted((a, b) => a.version.localeCompare(b.version)),
  ];
  return {
    version: POLICY_FORMAT + scanners.map((scanner) => scanner.version).join(","),
    scanners,
  };
};

export const scrubProviderLogs = Effect.fn("ProviderLogCleanup.scrub")(function* (
  directory: string,
  prefix: string,
  policy: ReturnType<typeof scrubPolicy>,
  swap: Swap,
  isCurrent: () => boolean,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const progressDir = path.join(directory, prefix + "scrub-progress");
  const temporary = path.join(progressDir, ".rewrite");
  const checkpointName = (id: string) => "file-" + id.replaceAll(":", "-");
  yield* fs.makeDirectory(progressDir, { recursive: true, mode: 0o700 });
  const entries = (yield* fs.readDirectory(directory)).filter(
    (name) => threadLogBasename(name, prefix) !== undefined,
  );
  const failed = new Set<string>();
  const counts = { total: entries.length, completed: 0, skipped: 0, failed: 0, stale: 0 };
  const expected = new Map<string, string>();
  let changedDuringPass = false;
  yield* Effect.logInfo("Provider log scrub started", { files: counts.total });

  yield* Effect.gen(function* () {
    for (const name of entries) {
      if (!isCurrent()) return;
      const file = path.join(directory, name);
      const outcome = yield* Effect.gen(function* () {
        const before = yield* fileIdentity(fs, file);
        if (!before) return "skipped" as const;
        const saved = yield* fs
          .readFileString(path.join(progressDir, checkpointName(before)))
          .pipe(ifMissing(""));
        const [savedVersion, savedIdentity] = saved.split("\n");
        // Every checkpoint in this format includes the built-ins.
        if (
          before === savedIdentity &&
          (savedVersion === policy.version ||
            (policy.scanners.length === 1 && savedVersion?.startsWith(POLICY_FORMAT)))
        ) {
          expected.set(name, before);
          return "skipped" as const;
        }
        const result = yield* rewrite(fs, file, before, temporary, policy.scanners, isCurrent).pipe(
          Effect.scoped,
          ifMissing("stale" as const),
        );
        if (result === "stale") return result;
        const after = result.changed ? yield* fileIdentity(fs, temporary) : result.snapshot;
        if (after === undefined) return "stale" as const;
        // The receipt describes the resulting file. Until the rename it cannot match the old file.
        yield* writeFileStringAtomically({
          filePath: path.join(progressDir, checkpointName(after)),
          contents: policy.version + "\n" + after,
        });
        if (
          result.changed &&
          !(yield* swap({
            file,
            before: result.snapshot,
            temporary,
            basename: threadLogBasename(name, prefix)!,
          }))
        ) {
          return "stale" as const;
        }
        expected.set(name, after);
        return "completed" as const;
      }).pipe(
        Effect.catch(() =>
          Effect.logWarning("Could not scrub provider event log").pipe(
            Effect.as("failed" as const),
          ),
        ),
      );
      counts[outcome]++;
      if (outcome === "failed") failed.add(name);
      if ((counts.completed + counts.skipped + counts.failed + counts.stale) % 50 === 0) {
        yield* Effect.logInfo("Provider log scrub progress", { ...counts });
      }
    }
    // A write can rotate a file into a name absent from the initial listing, or append
    // after a scan finished. Retry the changed files without holding the store lock.
    const liveCheckpoints = new Set<string>();
    for (const name of yield* fs.readDirectory(directory)) {
      if (threadLogBasename(name, prefix) === undefined || failed.has(name)) continue;
      const previous = expected.get(name);
      const current = yield* fileIdentity(fs, path.join(directory, name));
      if (current === undefined) continue;
      if (current !== previous) changedDuringPass = true;
      liveCheckpoints.add(checkpointName(current));
    }
    // Rotation changes the pathname but preserves the identity and its receipt.
    if (changedDuringPass || counts.failed > 0) return;
    for (const name of yield* fs.readDirectory(progressDir)) {
      if (name.startsWith("file-") && !liveCheckpoints.has(name)) {
        yield* fs.remove(path.join(progressDir, name), { force: true });
      }
    }
  }).pipe(
    Effect.ensuring(fs.remove(temporary, { force: true }).pipe(Effect.ignore)),
    Effect.onExit((exit) =>
      Effect.logInfo("Provider log scrub finished", {
        ...counts,
        needsRetry: changedDuringPass || counts.stale > 0 || counts.failed > 0,
        status: isCurrent() ? exit._tag : "superseded",
      }),
    ),
  );

  return { ...counts, retry: counts.stale > 0 || changedDuringPass };
});
