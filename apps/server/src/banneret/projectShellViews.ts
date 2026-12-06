import type { OrchestrationProjectShell } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { ServerConfig } from "../config.ts";
import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import { ProjectStoreV2 } from "../orchestration-v2/ProjectStore.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { DEVICE_DATA_HOME } from "./deviceHome.ts";
import { isLegacyDataDirectory, legacyDataFolder, scratchRootKey } from "./legacyScratch.ts";
import { ownerOf, ownersByKey } from "./relay/Facts.ts";
import { readForMemory } from "./Workspaces.ts";

/**
 * The server alone decides which projects are No project. Besides its current home (`isScratch`),
 * it flags a project whose folder is exactly a scratch root this account had before: `scratch` in
 * T3 Code's data folder or in the Hub's default one. Never by suffix, and never a project with a
 * repository identity or one a workspace claims.
 */
export const makeLegacyScratchClassifier = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const platform = yield* HostProcess.Platform;
  const { baseDir } = yield* ServerConfig;
  const environment = yield* ServerEnvironmentIdentity;
  const state = yield* Effect.context<Effect.Services<typeof readForMemory>>();
  const path = yield* Path.Path;
  const realPath = (folder: string) => fs.realPath(folder).pipe(Effect.orElseSucceed(() => folder));
  const home = yield* HostProcess.HomeDirectory;
  // The home the server uses now is not legacy, unless it sits in T3 Code's data folder.
  const current = (yield* isLegacyDataDirectory(baseDir))
    ? null
    : scratchRootKey(path.join(baseDir, "scratch"), platform);
  const roots = new Set<string>();
  for (const account of new Set([home, yield* realPath(home)]))
    for (const data of [legacyDataFolder, DEVICE_DATA_HOME]) {
      const folder = path.join(account, data);
      // Resolve the data folder, so recognition still works when scratch itself is missing.
      for (const root of new Set([folder, yield* realPath(folder)])) {
        const key = scratchRootKey(path.join(root, "scratch"), platform);
        if (key !== null && key !== current) roots.add(key);
      }
    }
  return Effect.fn("Banneret.classifyScratch")(function* <T extends OrchestrationProjectShell>(
    projects: ReadonlyArray<T>,
  ) {
    const candidates = projects.filter((project) => {
      const key = project.repositoryIdentity
        ? null
        : scratchRootKey(project.workspaceRoot, platform);
      return key !== null && roots.has(key);
    });
    if (candidates.length === 0) return projects;
    // Unreadable claims are unknown, not absent. A candidate could be a claimed project or a
    // scratch folder, so hide it: showing it would put its threads in Personal.
    const claims = yield* readForMemory.pipe(Effect.provideContext(state), Effect.option);
    if (Option.isNone(claims)) return projects.filter((project) => !candidates.includes(project));
    const owners = ownersByKey(claims.value);
    const environmentId = yield* environment.getEnvironmentId;
    return projects.map((project) =>
      candidates.includes(project) && ownerOf(owners, project, environmentId) === undefined
        ? { ...project, legacyScratch: true as const }
        : project,
    );
  });
});

export const layer = Layer.effectContext(
  Effect.gen(function* () {
    const store = yield* ProjectStoreV2;
    const projects = yield* ProjectService;
    const classify = yield* makeLegacyScratchClassifier;
    const classifyOne = <E>(shell: Effect.Effect<Option.Option<OrchestrationProjectShell>, E>) =>
      shell.pipe(
        Effect.flatMap((found) => classify(Option.toArray(found))),
        Effect.map(Option.fromIterable),
      );
    return Context.make(
      ProjectStoreV2,
      ProjectStoreV2.of({
        ...store,
        getShell: Effect.fn("BanneretProjectStore.getShell")((id) =>
          classifyOne(store.getShell(id)),
        ),
        listShells: Effect.fn("BanneretProjectStore.listShells")((options) =>
          store.listShells(options).pipe(Effect.flatMap(classify)),
        ),
      }),
    ).pipe(
      Context.add(
        ProjectService,
        ProjectService.of({
          ...projects,
          getShell: Effect.fn("BanneretProjectService.getShell")((id) =>
            classifyOne(projects.getShell(id)),
          ),
          listShells: Effect.fn("BanneretProjectService.listShells")((options) =>
            projects.listShells(options).pipe(Effect.flatMap(classify)),
          ),
        }),
      ),
    );
  }),
);
