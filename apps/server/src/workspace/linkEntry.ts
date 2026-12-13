// oxlint-disable effecttsgo/node-builtin-import -- Effect's `symlink` cannot ask for a junction.
// Banneret Hub: links into a task folder that stands in for a plain folder. Windows lets only
// administrators and Developer Mode make symlinks. Where it refuses, a folder gets a junction and
// a file gets a hard link, or a copy when the task folder is on another drive.
import * as NodeFSP from "node:fs/promises";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";

/** A copy bigger than this is not read to compare it, so its folder is kept. */
const COMPARE_MAX_BYTES = 16 * 1024 * 1024;

export const linkEntry = Effect.fnUntraced(function* (entry: string, link: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const isWindows = yield* HostProcess.isWindows;
  yield* fileSystem.symlink(entry, link).pipe(
    Effect.catchIf(
      (error) => isWindows && error.reason._tag === "PermissionDenied",
      () =>
        Effect.gen(function* () {
          if ((yield* fileSystem.stat(entry)).type === "Directory") {
            return yield* Effect.tryPromise({
              try: () => NodeFSP.symlink(entry, link, "junction"),
              catch: (cause) =>
                PlatformError.systemError({
                  _tag: "Unknown",
                  module: "FileSystem",
                  method: "symlink",
                  pathOrDescriptor: link,
                  cause,
                }),
            });
          }
          yield* fileSystem
            .link(entry, link)
            .pipe(Effect.catch(() => fileSystem.copyFile(entry, link)));
        }),
    ),
  );
});

/**
 * Whether the file at `target` is the hard link or unchanged copy `linkEntry` made of `source`.
 * Removing it loses nothing, since `source` holds the same bytes. A symlink or junction is not
 * asked about here: `readLink` finds those. Doubt answers no.
 */
export const isUnchangedStandIn = Effect.fnUntraced(
  function* (target: string, source: string) {
    const fileSystem = yield* FileSystem.FileSystem;
    if (!(yield* HostProcess.isWindows)) return false;
    // `stat` follows a link at `source`, which is the file a hard link or copy was made from.
    const [stood, original] = yield* Effect.all([fileSystem.stat(target), fileSystem.stat(source)]);
    if (stood.type !== "File" || original.type !== "File" || stood.size !== original.size)
      return false;
    if (
      stood.dev === original.dev &&
      Option.isSome(stood.ino) &&
      stood.ino.value === Option.getOrUndefined(original.ino)
    )
      return true;
    if (Number(stood.size) > COMPARE_MAX_BYTES) return false;
    const [left, right] = yield* Effect.all([
      fileSystem.readFile(target),
      fileSystem.readFile(source),
    ]);
    return Buffer.from(left).equals(right);
  },
  Effect.orElseSucceed(() => false),
);
