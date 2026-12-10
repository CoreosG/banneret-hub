// Banneret Hub: a company project assigned when a repository claim was enough has no folder claim, so
// it has no owner until someone saves the workspace, which a machine without a UI cannot do. Once,
// the projects that already existed get that claim. Later ones still need a person's.
import { type BanneretWorkspace, withWorkspaceClaims } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import { ProjectStoreV2 } from "../orchestration-v2/ProjectStore.ts";
import { ProjectEnrichmentService } from "../project/ProjectEnrichmentService.ts";
import { claimKeysOf, type FactsProject, ownersByKey } from "./relay/Facts.ts";
import * as Workspaces from "./Workspaces.ts";

/** Older than any choice a person made, so a claim or release a client sends later wins. */
const CLAIMED_AT = "1970-01-01T00:00:00.000Z";

/**
 * Its own file, because a write of `workspaces.json` keeps only workspaces. `cutoff` is the first
 * start: a run that did not finish retries with it, never with a later one.
 */
const Marker = Schema.fromJsonString(
  Schema.Struct({ cutoff: Schema.String, done: Schema.Boolean }),
);
const decodeMarker = Schema.decodeEffect(Marker);
const encodeMarker = Schema.encodeEffect(Marker);

/**
 * The folder claims to add: for each project a company holds by repository alone, unless any
 * workspace ever claimed or released its folder, or another one claims its repository too.
 */
function companyFolderClaims(
  workspaces: ReadonlyArray<BanneretWorkspace>,
  projects: ReadonlyArray<Pick<FactsProject, "workspaceRoot" | "repositoryIdentity">>,
  environmentId: string,
): BanneretWorkspace[] {
  const owners = ownersByKey(workspaces);
  const added = new Map<BanneretWorkspace, Map<string, boolean>>();
  for (const project of projects) {
    const { folder, repo } = claimKeysOf(project, environmentId);
    if (repo === undefined || owners.claimedFolders.has(folder) || owners.contested.has(repo))
      continue;
    const company = owners.get(repo);
    if (company?.kind !== "enterprise") continue;
    added.set(company, (added.get(company) ?? new Map()).set(folder, false));
  }
  // The record keeps its own time, so this never outranks a rename or deletion made elsewhere.
  return [...added].map(([workspace, claims]) => ({
    ...withWorkspaceClaims(workspace, claims, CLAIMED_AT),
    updatedAt: workspace.updatedAt,
  }));
}

export const backfillCompanyFolderClaims = Effect.fn("Banneret.backfillCompanyFolderClaims")(
  function* (startedAt: string) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const file = path.join(
      path.dirname(yield* Workspaces.workspacesFilePath),
      "company-folder-backfill.json",
    );
    const marker = yield* fs.readFileString(file).pipe(
      Effect.flatMap(decodeMarker),
      Effect.catchReason("PlatformError", "NotFound", () => Effect.undefined),
    );
    if (marker?.done) return;
    const cutoff = marker?.cutoff ?? startedAt;
    const save = Effect.fnUntraced(function* (done: boolean) {
      yield* fs.makeDirectory(path.dirname(file), { recursive: true });
      yield* fs.writeFileString(`${file}.new`, yield* encodeMarker({ cutoff, done }));
      yield* fs.rename(`${file}.new`, file);
    });
    yield* save(false);

    const store = yield* ProjectStoreV2;
    const enrichment = yield* ProjectEnrichmentService;
    const existing = (yield* store.list()).filter(
      (project) => Date.parse(project.createdAt) <= Date.parse(cutoff),
    );
    // Reads each remote now: project shells carry no repository until something has asked for it.
    const projects = yield* Effect.forEach(
      existing,
      ({ workspaceRoot }) =>
        enrichment
          .readRepositoryIdentity(workspaceRoot)
          .pipe(Effect.map((repositoryIdentity) => ({ workspaceRoot, repositoryIdentity }))),
      { concurrency: 4 },
    );
    const environmentId = yield* (yield* ServerEnvironmentIdentity).getEnvironmentId;
    yield* Workspaces.update((stored) => companyFolderClaims(stored, projects, environmentId));
    yield* save(true);
  },
);

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    // Read before the server takes commands, so no project made from now on counts as existing.
    const startedAt = DateTime.formatIso(yield* DateTime.now);
    yield* backfillCompanyFolderClaims(startedAt).pipe(
      Effect.ignoreCause({ log: true }),
      Effect.forkScoped,
    );
  }),
);
