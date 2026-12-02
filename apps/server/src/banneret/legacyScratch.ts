// @effect-diagnostics nodeBuiltinImport:off - userInfo reads the server account's home independently of HOME.
import * as NodeOS from "node:os";
import type { OrchestrationProjectShell } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

export const makeLegacyScratchClassifier = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const canonical = (target: string) => fs.realPath(target).pipe(Effect.option);
  const accountHome = Effect.sync(() => {
    try {
      return NodeOS.userInfo().homedir;
    } catch {
      return undefined;
    }
  });

  return Effect.fn("Banneret.classifyLegacyScratch")(function* (
    projects: ReadonlyArray<OrchestrationProjectShell>,
    home?: string,
  ) {
    if (projects.length === 0) return projects;
    const serverHome = home ?? (yield* accountHome);
    if (!serverHome) return projects;
    const scratch = yield* canonical(path.join(serverHome, ".t3", "scratch"));
    if (scratch._tag === "None") return projects;
    return yield* Effect.forEach(
      projects,
      (project) =>
        canonical(project.workspaceRoot).pipe(
          Effect.map((root) =>
            root._tag === "Some" && root.value === scratch.value
              ? { ...project, legacyScratch: true as const }
              : project,
          ),
        ),
      { concurrency: 16 },
    );
  });
});
