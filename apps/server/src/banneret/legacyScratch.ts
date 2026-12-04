import * as HostProcess from "@t3tools/shared/HostProcess";
import { isWindowsAbsolutePath, normalizeProjectPathForComparison } from "@t3tools/shared/path";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

const legacyDataFolder = ".t3";
export { legacyDataFolder };

export const makeLegacyScratchPaths = Effect.fn("Banneret.legacyScratchPaths")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = path.resolve(yield* HostProcess.HomeDirectory);
  const realHome = yield* fs.realPath(home).pipe(Effect.orElseSucceed(() => home));
  const data = path.join(home, legacyDataFolder);
  const dataAtRealHome = path.join(realHome, legacyDataFolder);
  // Resolve the data directory so recognition still works when scratch itself is missing.
  const realData = yield* fs
    .realPath(dataAtRealHome)
    .pipe(Effect.orElseSucceed(() => dataAtRealHome));
  const dataRoots = [...new Set([data, dataAtRealHome, realData])];
  const scratchRoots = new Set(dataRoots.map((root) => path.join(root, "scratch")));

  const isWithin = (candidate: string, roots: Iterable<string>) => {
    const resolved = path.resolve(candidate);
    for (const root of roots) {
      if (resolved === root || resolved.startsWith(path.join(root, path.sep))) return true;
    }
    return false;
  };
  const containsScratch = (candidate: string) =>
    path.isAbsolute(candidate) && isWithin(candidate, scratchRoots);

  return {
    containsScratch,
    containsData: (candidate: string) => isWithin(candidate, dataRoots),
    realPathOf: (directory: string) =>
      containsScratch(directory)
        ? Effect.succeed(directory)
        : fs.realPath(directory).pipe(Effect.orElseSucceed(() => directory)),
  };
});

/** A folder as this platform compares folders: no trailing separator, no case on Windows or macOS. */
export const scratchRootKey = (candidate: string, platform: NodeJS.Platform) => {
  const key = normalizeProjectPathForComparison(candidate);
  if (!key.startsWith("/") && !isWindowsAbsolutePath(key)) return null;
  return platform === "win32" || platform === "darwin" ? key.toLowerCase() : key;
};

export const isLegacyDataDirectory = Effect.fn("Banneret.isLegacyDataDirectory")(function* (
  baseDir: string,
) {
  const { containsData } = yield* makeLegacyScratchPaths();
  if (containsData(baseDir)) return true;

  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  // A configured alias can point at the old data directory, including a subfolder not created yet.
  for (let ancestor = path.resolve(baseDir); ; ancestor = path.dirname(ancestor)) {
    const real = yield* fs.realPath(ancestor).pipe(Effect.option);
    if (Option.isSome(real))
      return containsData(path.resolve(real.value, path.relative(ancestor, baseDir)));
    if (path.dirname(ancestor) === ancestor) return false;
  }
});
