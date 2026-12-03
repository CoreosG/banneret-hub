import type { OrchestrationProjectShell } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

const legacyDataFolder = ".t3";

const alternateCase = (name: string) =>
  name.replace(/[a-z]/i, (letter) =>
    letter === letter.toLowerCase() ? letter.toUpperCase() : letter.toLowerCase(),
  );

export const makeLegacyScratchPaths = Effect.fn("Banneret.legacyScratchPaths")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = path.resolve(yield* HostProcess.HomeDirectory);
  const platform = yield* HostProcess.Platform;
  const realHome = yield* fs.realPath(home).pipe(Effect.orElseSucceed(() => home));

  // Probe existing directory names, stopping at the home when the old data directory is absent.
  // Never look up scratch itself. Saved projects can outlive that directory.
  const caseFolds = Effect.fnUntraced(function* (directory: string) {
    for (let target = directory; path.dirname(target) !== target; target = path.dirname(target)) {
      const name = path.basename(target);
      const alternate = alternateCase(name);
      if (alternate === name) continue;
      const original = yield* fs.stat(target).pipe(Effect.option);
      if (Option.isNone(original)) continue;
      const other = yield* fs.stat(path.join(path.dirname(target), alternate)).pipe(Effect.option);
      return (
        Option.isSome(other) &&
        original.value.dev === other.value.dev &&
        Option.isSome(original.value.ino) &&
        Option.isSome(other.value.ino) &&
        original.value.ino.value > 0n &&
        original.value.ino.value === other.value.ino.value
      );
    }
    return false;
  });

  const roots = yield* Effect.forEach(new Set([home, realHome]), (accountHome) =>
    Effect.gen(function* () {
      const data = path.join(accountHome, legacyDataFolder);
      const fold = (platform === "darwin" || platform === "win32") && (yield* caseFolds(data));
      const key = (value: string) => (fold ? value.toLowerCase() : value);
      return { key, data: key(data), scratch: key(path.join(data, "scratch")) };
    }),
  );

  const contains = (candidate: string, root: string) =>
    candidate === root || candidate.startsWith(root + path.sep);

  return {
    isScratchRoot: (candidate: string) =>
      path.isAbsolute(candidate) &&
      roots.some(({ key, scratch }) => key(path.resolve(candidate)) === scratch),
    containsScratch: (candidate: string) =>
      path.isAbsolute(candidate) &&
      roots.some(({ key, scratch }) => contains(key(path.resolve(candidate)), scratch)),
    containsData: (candidate: string) =>
      roots.some(({ key, data }) => contains(key(path.resolve(candidate)), data)),
  };
});

export const makeLegacyScratchClassifier = makeLegacyScratchPaths().pipe(
  Effect.map(
    ({ isScratchRoot }) =>
      (project: OrchestrationProjectShell) =>
        isScratchRoot(project.workspaceRoot)
          ? { ...project, legacyScratch: true as const }
          : project,
  ),
);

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
