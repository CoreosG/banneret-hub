// oxlint-disable effecttsgo/node-builtin-import -- Yield between chunks and commit closed files without an async gap.
import * as NodeFS from "node:fs";
import * as NodeTimersPromises from "node:timers/promises";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import { retryLockedRename } from "../retryLockedRename.ts";
import {
  REDACTED,
  REDACTED_JSON,
  redactSecretJsonSteps,
  redactSecretTextSteps,
} from "./localSecretPolicy.ts";
import { builtInSecrets, type SecretScanner } from "./secretScan.ts";

const READ_BYTES = 16 * 1024;
const MAX_RECORD_LENGTH = 64 * 1024;
const POLICY_FORMAT = "2:";
const yieldToIO = Effect.promise(() => NodeTimersPromises.setImmediate());

export function providerLogBasename(name: string, prefix: string): string | undefined {
  if (name.startsWith(prefix)) return /^(.*\.log)(?:\.\d+)?$/s.exec(name)?.[1];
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

const fileIdentity = (fs: FileSystem.FileSystem, file: string) =>
  fs.lstat(file).pipe(
    Effect.map((info) => (info.type === "File" ? identity(info) : undefined)),
    ifMissing(undefined),
  );

class ProviderLogFileError extends Schema.TaggedError<ProviderLogFileError>()(
  "ProviderLogFileError",
  { cause: Schema.Defect() },
) {}

export const mutateLogFile = <A>(operation: () => A) =>
  Effect.try({
    try: operation,
    catch: (cause) => new ProviderLogFileError({ cause }),
  });

export const replaceClosedLog: Swap = ({ file, before, temporary }) =>
  // Each attempt checks again that the log is still the one that was scrubbed.
  retryLockedRename(
    mutateLogFile(() => {
      const stat = NodeFS.lstatSync(file, { throwIfNoEntry: false, bigint: true });
      if (!stat?.isFile() || [stat.ino, stat.size, stat.mtime.getTime()].join(":") !== before)
        return false;
      NodeFS.renameSync(temporary, file);
      return true;
    }),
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

  for (;;) {
    if (!isCurrent()) return "superseded" as const;
    const count = yield* source.read(buffer);
    if (count === 0) break;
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

  take(decoder.decode());
  deadline = performance.now() + 8;
  const last = yield* record();
  if (last !== "") yield* target.writeAll(encoder.encode(last));
  if (changed) yield* target.sync;
  return changed;
});

type Swap = (input: {
  file: string;
  before: string;
  temporary: string;
}) => Effect.Effect<boolean, Error>;

// The format version also covers scanner semantics and the record size limit.
export const scrubPolicy = (company: readonly SecretScanner[], builtIn = builtInSecrets) => {
  const scanners = [builtIn, ...company.toSorted((a, b) => a.version.localeCompare(b.version))];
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
  snapshot?: readonly string[],
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const progressDir = path.join(directory, prefix + "scrub-progress");
  const temporary = path.join(progressDir, ".rewrite");
  const checkpointName = (id: string) => "file-" + id.replaceAll(":", "-");
  yield* fs.makeDirectory(progressDir, { recursive: true, mode: 0o700 });
  const entries =
    snapshot ??
    (yield* fs.readDirectory(directory)).filter(
      (name) => /\.log\.\d+$/.test(name) && providerLogBasename(name, prefix) !== undefined,
    );
  const counts = { total: entries.length, completed: 0, skipped: 0, failed: 0 };
  const checkpoints = new Set<string>();
  yield* Effect.logInfo("Provider log scrub started", { files: counts.total });

  yield* Effect.gen(function* () {
    for (const name of entries) {
      if (!isCurrent()) return;
      const file = path.join(directory, name);
      const outcome = yield* Effect.gen(function* () {
        const before = yield* fileIdentity(fs, file);
        if (!before) return "skipped" as const;
        const previous = checkpointName(before);
        const saved = yield* fs
          .readFileString(path.join(progressDir, previous))
          .pipe(ifMissing(""));
        if (saved === policy.version + "\n" + before) {
          checkpoints.add(previous);
          return "skipped" as const;
        }
        const changed = yield* rewrite(
          fs,
          file,
          before,
          temporary,
          policy.scanners,
          isCurrent,
        ).pipe(Effect.scoped, ifMissing("stale" as const));
        if (changed === "superseded" || !isCurrent()) return "skipped" as const;
        if (changed === "stale") {
          return (yield* fileIdentity(fs, file)) ? ("failed" as const) : ("skipped" as const);
        }
        const after = changed ? yield* fileIdentity(fs, temporary) : before;
        if (after === undefined) return "failed" as const;
        const checkpoint = checkpointName(after);
        // Until the swap, this checkpoint cannot match the original file.
        yield* writeFileStringAtomically({
          filePath: path.join(progressDir, checkpoint),
          contents: policy.version + "\n" + after,
        });
        if (!isCurrent()) return "skipped" as const;
        if (changed && !(yield* swap({ file, before, temporary }))) {
          return (yield* fileIdentity(fs, file)) ? ("failed" as const) : ("skipped" as const);
        }
        checkpoints.add(checkpoint);
        return "completed" as const;
      }).pipe(
        Effect.catch(() =>
          Effect.logWarning("Could not scrub provider event log").pipe(
            Effect.as("failed" as const),
          ),
        ),
      );
      counts[outcome]++;
      if ((counts.completed + counts.skipped + counts.failed) % 50 === 0) {
        yield* Effect.logInfo("Provider log scrub progress", { ...counts });
      }
    }
    if (counts.failed > 0 || !isCurrent()) return;
    for (const name of yield* fs.readDirectory(progressDir)) {
      if (name.startsWith("file-") && !checkpoints.has(name)) {
        yield* fs.remove(path.join(progressDir, name), { force: true });
      }
    }
  }).pipe(
    Effect.ensuring(fs.remove(temporary, { force: true }).pipe(Effect.ignore)),
    Effect.onExit((exit) =>
      Effect.logInfo("Provider log scrub finished", {
        ...counts,
        needsRetry: counts.failed > 0,
        status: isCurrent() ? exit._tag : "superseded",
      }),
    ),
  );

  return counts;
});
