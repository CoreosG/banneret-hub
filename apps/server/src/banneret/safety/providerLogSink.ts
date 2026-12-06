import { makeAsyncRotatingFileSink, RotatingFileSinkError } from "@t3tools/shared/logging";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Semaphore from "effect/Semaphore";

type SinkOptions = Parameters<typeof makeAsyncRotatingFileSink>[0];
interface Rotation {
  readonly rotate: (file: string, maxFiles: number) => Effect.Effect<void, Error> | undefined;
}

/**
 * A provider log's file sink. When privacy rotates a log into timestamped archives, the stock sink
 * only appends: this one counts the bytes and rotates through `rotate` instead of renumbering
 * `.1`…`.n`, and it prunes nothing at startup.
 */
export const rotatingSink = (privacy: Rotation | undefined, options: SinkOptions) => {
  const rotateFile = privacy?.rotate(options.filePath, options.maxFiles);
  if (rotateFile === undefined) return makeAsyncRotatingFileSink(options);
  return Effect.gen(function* () {
    // The stock sink rejects these limits before it touches the directory.
    if (options.maxBytes < 1 || options.maxFiles < 1)
      return yield* makeAsyncRotatingFileSink(options);
    // Limits past any real file keep the stock sink from rotating or pruning on its own.
    const append = yield* makeAsyncRotatingFileSink({
      filePath: options.filePath,
      maxBytes: Number.MAX_SAFE_INTEGER,
      maxFiles: Number.MAX_SAFE_INTEGER,
    });
    const fs = yield* FileSystem.FileSystem;
    const failure = (operation: RotatingFileSinkError["operation"]) => (cause: unknown) =>
      new RotatingFileSinkError({ operation, filePath: options.filePath, cause });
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
            const length = typeof chunk === "string" ? Buffer.byteLength(chunk) : chunk.length;
            if (length === 0) return;
            if (currentSize > 0 && currentSize + length > options.maxBytes) yield* rotate;
            yield* append.write(chunk);
            currentSize += length;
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
