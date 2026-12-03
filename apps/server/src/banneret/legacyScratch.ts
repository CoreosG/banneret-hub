// @effect-diagnostics nodeBuiltinImport:off - userInfo reads the account's home independently of HOME.
import * as NodeOS from "node:os";
import type { OrchestrationProjectShell } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

const legacyDataFolder = ".t3";

const readAccountHome = () => {
  try {
    return NodeOS.userInfo().homedir;
  } catch {
    return undefined;
  }
};

export const makeLegacyScratchClassifier = Effect.fn("Banneret.legacyScratchClassifier")(function* (
  accountHome = readAccountHome(),
  configuredHome?: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const processHome = yield* HostProcess.HomeDirectory;
  const homes = new Set<string>();
  const realHome = (home: string) => fs.realPath(home).pipe(Effect.option);
  // Resolve only the home. A saved scratch root can be valid even when the old data is gone.
  for (const home of new Set([processHome, accountHome, configuredHome])) {
    if (!home || !path.isAbsolute(home)) continue;
    homes.add(path.resolve(home));
    const real = yield* realHome(home);
    if (Option.isSome(real)) homes.add(real.value);
  }

  return (projects: ReadonlyArray<OrchestrationProjectShell>) =>
    Effect.forEach(
      projects,
      Effect.fnUntraced(function* (project) {
        if (!path.isAbsolute(project.workspaceRoot)) return project;
        const root = path.resolve(project.workspaceRoot);
        const data = path.dirname(root);
        if (path.basename(root) !== "scratch" || path.basename(data) !== legacyDataFolder)
          return project;
        const home = path.dirname(data);
        if (homes.has(home)) return { ...project, legacyScratch: true as const };
        if (home.split(path.sep).includes(legacyDataFolder)) return project;
        const real = yield* realHome(home);
        return Option.isSome(real) && homes.has(real.value)
          ? { ...project, legacyScratch: true as const }
          : project;
      }),
      { concurrency: 16 },
    );
});
