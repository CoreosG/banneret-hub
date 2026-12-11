import type { OrchestrationProjectShell } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import { ServerConfig } from "../../config.ts";
import { ServerEnvironmentIdentity } from "../../environment/ServerEnvironment.ts";
import { ProjectStoreV2 } from "../../orchestration-v2/ProjectStore.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { GitVcsDriver } from "../../vcs/GitVcsDriver.ts";
import { isWithinRoot, UnknownWorkspaceError } from "../../workspace/KnownWorkspaces.ts";
import { isFilesystemRoot, managedWorktreesDirectories } from "../../worktreesDirectory.ts";
import { ownerOf, ownersByKey } from "../relay/Facts.ts";
import * as Workspaces from "../Workspaces.ts";

type DirectoryOwners = ReturnType<typeof ownerOf>;
type Lookup = {
  readonly ownersFor: (realPath: string) => ReadonlySet<DirectoryOwners>;
  /** Every project folder that holds one of the asked paths, or sits inside one. */
  readonly roots: ReadonlyArray<string>;
};

export class DirectoryProjects extends Context.Reference<{
  readonly owners: (paths: ReadonlyArray<string>) => Effect.Effect<Lookup, UnknownWorkspaceError>;
}>("t3/banneret/DirectoryProjects", {
  defaultValue: () => ({ owners: ([cwd = ""]) => Effect.fail(new UnknownWorkspaceError({ cwd })) }),
}) {}

// The upstream write guard answers whether a path is known. Transfers also need all matching
// project owners, including nested projects, and reuse that snapshot for the whole operation.
export const layer = Layer.effect(
  DirectoryProjects,
  Effect.gen(function* () {
    const { worktreesDir } = yield* ServerConfig;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const settings = yield* ServerSettingsService;
    const projects = yield* ProjectStoreV2;
    const sql = yield* SqlClient.SqlClient;
    const git = yield* GitVcsDriver;
    const identity = yield* ServerEnvironmentIdentity;
    const context = yield* Effect.context<Effect.Services<typeof Workspaces.readForMemory>>();

    const resolveRoot = (value: string) => {
      const resolved = path.resolve(value);
      return fs.realPath(resolved).pipe(
        Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(resolved)),
        Effect.orElseSucceed(() => null),
        Effect.map((root) => (root === null || isFilesystemRoot(root, path) ? null : root)),
      );
    };

    return {
      owners: Effect.fn("DirectoryProjects.owners")(
        function* (paths) {
          const byKey = ownersByKey(
            yield* Workspaces.readForMemory.pipe(Effect.provideContext(context)),
          );
          const environment = yield* identity.getEnvironmentId;
          const worktreeSettings = yield* settings.getSettings.pipe(
            Effect.orElseSucceed(() => ({
              worktreesDirectory: "",
              previousWorktreesDirectories: [],
            })),
          );
          const managed = managedWorktreesDirectories(
            worktreeSettings,
            worktreesDir,
            path,
            yield* HostProcess.HomeDirectory,
          );
          const shells = yield* projects.listShells();
          const roots = new Map<string, Set<DirectoryOwners>>();
          const relevant = (root: string) =>
            paths.some(
              (entry) => isWithinRoot(path, entry, root) || isWithinRoot(path, root, entry),
            );
          const add = (root: string, project: OrchestrationProjectShell) => {
            const owner = ownerOf(byKey, project, environment);
            const owners = roots.get(root);
            if (owners) owners.add(owner);
            else roots.set(root, new Set([owner]));
          };

          for (const project of shells) {
            for (const folder of [
              project.workspaceRoot,
              ...(project.trackedFolders ?? []).map((f) => f.path),
            ]) {
              const root = yield* resolveRoot(folder);
              if (root !== null && relevant(root)) add(root, project);
            }
          }

          const threads = yield* sql<{ readonly worktreePath: string; readonly projectId: string }>`
          SELECT DISTINCT
            json_extract(payload_json, '$.worktreePath') AS "worktreePath",
            project_id AS "projectId"
          FROM orchestration_v2_projection_threads
          WHERE deleted_at IS NULL AND json_extract(payload_json, '$.worktreePath') IS NOT NULL
        `.pipe(NodeSqliteClient.readOnly);
          const projectsById = new Map(shells.map((project) => [project.id as string, project]));
          const worktreesByProject = new Map<string, ReadonlyArray<string | null>>();
          for (const { worktreePath, projectId } of threads) {
            const project = projectsById.get(projectId);
            if (!project || !path.isAbsolute(worktreePath)) continue;
            const root = yield* resolveRoot(worktreePath);
            if (root === null || !relevant(root)) continue;
            if (
              !managed.some((directory) =>
                isWithinRoot(path, path.resolve(worktreePath), directory),
              )
            ) {
              let listed = worktreesByProject.get(projectId);
              if (listed === undefined) {
                listed = yield* git.listWorktreePaths(project.workspaceRoot).pipe(
                  Effect.flatMap((paths) => Effect.forEach(paths, resolveRoot)),
                  Effect.orElseSucceed(() => []),
                );
                worktreesByProject.set(projectId, listed);
              }
              if (!listed.includes(root)) continue;
            }
            add(root, project);
          }

          return {
            ownersFor: (realPath: string) => {
              const matches = new Set<DirectoryOwners>();
              for (const [root, owners] of roots) {
                if (isWithinRoot(path, realPath, root)) {
                  for (const owner of owners) matches.add(owner);
                }
              }
              return matches;
            },
            roots: [...roots.keys()],
          };
        },
        (effect, [cwd = ""]) =>
          Effect.mapError(effect, (cause) => new UnknownWorkspaceError({ cwd, cause })),
      ),
    };
  }),
);
