import {
  type EnvironmentId,
  type ProjectId,
  type ThreadId,
  scratchThreadWorkspaceId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { ServerConfig } from "../config.ts";
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import type { ProjectService } from "../project/ProjectService.ts";
import { ownerOf, ownersByKey } from "./relay/Facts.ts";
import { readScratchOwners } from "./ScratchOwnership.ts";
import { readForMemory } from "./Workspaces.ts";

type ThreadProject = { readonly id: ThreadId; readonly projectId: ProjectId };

export const makeWorkspaceThreadListFilter = Effect.gen(function* () {
  const config = yield* Effect.serviceOption(ServerConfig);
  const fs = yield* Effect.serviceOption(FileSystem.FileSystem);
  const path = yield* Effect.serviceOption(Path.Path);
  const folders = yield* Effect.serviceOption(ManagedProjectFolders);
  const state =
    Option.isSome(config) && Option.isSome(fs) && Option.isSome(path)
      ? Context.make(ServerConfig, config.value).pipe(
          Context.add(FileSystem.FileSystem, fs.value),
          Context.add(Path.Path, path.value),
        )
      : undefined;
  return Effect.fn("Banneret.filterWorkspaceThreadList")(function* <T extends ThreadProject>(
    projects: Pick<ProjectService["Service"], "listShells">,
    environmentId: EnvironmentId,
    caller: ThreadProject | null | undefined,
    threads: ReadonlyArray<T>,
  ) {
    // A linked or unresolved caller has no local workspace identity.
    if (caller === null) return [];
    if (!state) return threads;
    const workspaces = yield* readForMemory.pipe(Effect.provideContext(state));
    if (workspaces.length === 0) return threads;
    const scratchOwners = yield* readScratchOwners.pipe(Effect.provideContext(state));
    const projectOwners = ownersByKey(workspaces);
    const byId = new Map((yield* projects.listShells()).map((project) => [project.id, project]));
    const memberships = yield* Effect.forEach(
      [...new Set(threads.map((thread) => thread.projectId).concat(caller?.projectId ?? []))],
      (id) =>
        Effect.gen(function* () {
          const project = byId.get(id);
          const scratch =
            project?.legacyScratch ||
            (Option.isSome(folders) && (yield* folders.value.isScratchProject(id)));
          return [
            id,
            { scratch, owner: project ? ownerOf(projectOwners, project, environmentId) : null },
          ] as const;
        }),
    );
    const membership = new Map(memberships);
    const workspaceOf = (thread: ThreadProject) => {
      const project = membership.get(thread.projectId);
      return project?.scratch
        ? scratchThreadWorkspaceId(scratchOwners, thread.id, workspaces)
        : !project || project.owner === null
          ? undefined
          : (project.owner?.id ?? null);
    };
    const callerWorkspace = caller ? workspaceOf(caller) : null;
    return callerWorkspace === undefined
      ? []
      : threads.filter((thread) => workspaceOf(thread) === callerWorkspace);
  });
});
