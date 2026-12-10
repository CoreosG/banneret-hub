// Banneret Hub: a company project assigned when a repository claim was enough has no folder claim, so
// it has no owner until someone saves the workspace, which a machine without a UI cannot do. The
// server adds that claim for what a company already had when the folder claim became required.
import { type BanneretWorkspace, withWorkspaceClaims } from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import { type ProjectRow, ProjectStoreV2 } from "../orchestration-v2/ProjectStore.ts";
import { ProjectEnrichmentService } from "../project/ProjectEnrichmentService.ts";
import { claimKeysOf, type FactsProject, ownersByKey } from "./relay/Facts.ts";
import * as Workspaces from "./Workspaces.ts";

/**
 * When v0.1.1409, the first release to require a folder claim, was published. A project or a
 * repository claim made later may never have been reported, so it still needs a person.
 */
const REQUIRED_SINCE = Date.parse("2026-12-10T11:50:56Z");
const predatesRequirement = (time: string) => Date.parse(time) <= REQUIRED_SINCE;

/** Older than any choice a person made, so a claim or release a client sends later wins. */
const CLAIMED_AT = "1970-01-01T00:00:00.000Z";

/**
 * Written once a run finishes: the projects whose repository could not be read, to try again on
 * later starts. Its own file, because a write of `workspaces.json` keeps only workspaces.
 */
const Marker = Schema.fromJsonString(Schema.Struct({ retry: Schema.Array(Schema.String) }));
const decodeMarker = Schema.decodeEffect(Marker);
const encodeMarker = Schema.encodeEffect(Marker);

type Candidate = Pick<ProjectRow, "projectId"> &
  Pick<FactsProject, "workspaceRoot" | "repositoryIdentity">;

/**
 * The folder claims to add: for each project a company holds by a repository claim that predates the
 * requirement, unless any workspace ever claimed or released its folder, or another one claims its
 * repository too. `retry` lists the unclaimed folders whose repository is unknown.
 */
function companyFolderClaims(
  workspaces: ReadonlyArray<BanneretWorkspace>,
  projects: ReadonlyArray<Candidate>,
  environmentId: string,
) {
  const owners = ownersByKey(workspaces);
  const added = new Map<BanneretWorkspace, Map<string, boolean>>();
  const retry: string[] = [];
  for (const project of projects) {
    const { folder, repo } = claimKeysOf(project, environmentId);
    if (owners.claimedFolders.has(folder)) continue;
    if (repo === undefined) {
      retry.push(project.projectId);
      continue;
    }
    const company = owners.get(repo);
    if (company?.kind !== "enterprise" || owners.contested.has(repo)) continue;
    // A record without per-claim times dates every claim by its own.
    if (!predatesRequirement(company.projectClaims?.[repo]?.updatedAt ?? company.updatedAt))
      continue;
    added.set(company, (added.get(company) ?? new Map()).set(folder, false));
  }
  return {
    // The record keeps its own time, so this never outranks a rename or deletion made elsewhere.
    claims: [...added].map(([workspace, claims]) => ({
      ...withWorkspaceClaims(workspace, claims, CLAIMED_AT),
      updatedAt: workspace.updatedAt,
    })),
    retry,
  };
}

export const backfillCompanyFolderClaims = Effect.fn("Banneret.backfillCompanyFolderClaims")(
  function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const file = path.join(
      path.dirname(yield* Workspaces.workspacesFilePath),
      "company-folder-backfill.json",
    );
    // A damaged marker counts as none: the run is safe to repeat, and replaces it.
    const marker = yield* fs.readFileString(file).pipe(
      Effect.flatMap(decodeMarker),
      Effect.catchReason("PlatformError", "NotFound", () => Effect.undefined),
      Effect.catchTags({ SchemaError: () => Effect.undefined }),
    );
    if (marker?.retry.length === 0) return;

    const store = yield* ProjectStoreV2;
    const enrichment = yield* ProjectEnrichmentService;
    const pending = (yield* store.list()).filter(
      (project) =>
        predatesRequirement(project.createdAt) &&
        (marker === undefined || marker.retry.includes(project.projectId)),
    );
    // Reads each remote now: project shells carry no repository until something has asked for it.
    const projects = yield* Effect.forEach(
      pending,
      ({ projectId, workspaceRoot }) =>
        enrichment
          .readRepositoryIdentity(workspaceRoot)
          .pipe(
            Effect.map((repositoryIdentity) => ({ projectId, workspaceRoot, repositoryIdentity })),
          ),
      { concurrency: 4 },
    );
    const environmentId = yield* (yield* ServerEnvironmentIdentity).getEnvironmentId;
    let retry: ReadonlyArray<string> = [];
    yield* Workspaces.update(
      (stored) => {
        const result = companyFolderClaims(stored, projects, environmentId);
        retry = result.retry;
        return result.claims;
      },
      Effect.suspend(() => encodeMarker({ retry })).pipe(
        Effect.flatMap((contents) => writeFileStringAtomically({ filePath: file, contents })),
      ),
    );
  },
);

export const layer = Layer.effectDiscard(
  backfillCompanyFolderClaims().pipe(Effect.ignoreCause({ log: true }), Effect.forkScoped),
);
