import { makeAsyncRotatingFileSink, RotatingFileSinkError } from "@t3tools/shared/logging";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Semaphore from "effect/Semaphore";

type SinkOptions = Parameters<typeof makeAsyncRotatingFileSink>[0];
interface Rotation {
  readonly rotate: (file: string, maxFiles: number) => Effect.Effect<void, Error> | undefined;
}

/**
 * A provider log's file sink. When privacy rotates a log into timestamped archives, the stock
 * sink's renumbering and startup prune do not apply: this one appends, counts the bytes and
 * rotates through `rotate`, and never lists the log directory.
 */
export const rotatingSink = (privacy: Rotation | undefined, options: SinkOptions) => {
  const rotateFile = privacy?.rotate(options.filePath, options.maxFiles);
  if (rotateFile === undefined) return makeAsyncRotatingFileSink(options);
  return Effect.gen(function* () {
    // The stock sink rejects these limits before it touches the directory.
    if (options.maxBytes < 1 || options.maxFiles < 1)
      return yield* makeAsyncRotatingFileSink(options);
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const failure = (operation: RotatingFileSinkError["operation"]) => (cause: unknown) =>
      new RotatingFileSinkError({ operation, filePath: options.filePath, cause });
    yield* fs
      .makeDirectory(path.dirname(options.filePath), { recursive: true })
      .pipe(Effect.mapError(failure("initialize")));
    const readSize = fs.stat(options.filePath).pipe(
      Effect.map((stat) => Number(stat.size)),
      Effect.catch((cause) =>
        cause.reason._tag === "NotFound" ? Effect.succeed(0) : Effect.fail(failure("read")(cause)),
      ),
    );
    let currentSize = yield* readSize;
    const semaphore = yield* Semaphore.make(1);
    const rotate = rotateFile.pipe(
      Effect.andThen(
        Effect.sync(() => {
          currentSize = 0;
        }),
      ),
      Effect.mapError(failure("rotate")),
    );
    const write = (chunk: string | Buffer) =>
      semaphore
        .withPermits(1)(
          Effect.gen(function* () {
            const buffer = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
            if (buffer.length === 0) return;
            if (currentSize > 0 && currentSize + buffer.length > options.maxBytes) yield* rotate;
            yield* fs
              .writeFile(options.filePath, buffer, { flag: "a" })
              .pipe(Effect.mapError(failure("write")));
            currentSize += buffer.length;
          }).pipe(
            Effect.tapError(() =>
              readSize.pipe(
                Effect.tap((size) =>
                  Effect.sync(() => {
                    currentSize = size;
                  }),
                ),
                Effect.ignore,
              ),
            ),
          ),
        )
        .pipe(Effect.uninterruptible);
    return { write };
  });
};
