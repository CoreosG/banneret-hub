import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentId, ProjectId, type BanneretEnrolmentView } from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as ServerConfig from "../config.ts";
import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import { layerProjectService } from "../orchestration-v2/runtimeLayer.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectEnrichment from "../project/ProjectEnrichmentService.ts";
import { ProjectFaviconResolver } from "../project/ProjectFaviconResolver.ts";
import { RepositoryIdentityResolver } from "../project/RepositoryIdentityResolver.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import { makePauseStore } from "./PauseStore.ts";
import * as PauseWorkspace from "./PauseWorkspace.ts";
import { BanneretEnrolment, type RelayEnrolment } from "./relay/Enrolment.ts";
import * as Workspaces from "./Workspaces.ts";

const origin = "https://relay.example.test";
const companyRoot = "/projects/company";
const personalRoot = "/projects/personal";
const companyProject = ProjectId.make("company-project");
const personalProject = ProjectId.make("personal-project");
const repositoryKey = "github.com/acme/company";

const layer = (
  resolve: RepositoryIdentityResolver["Service"]["resolve"],
  agentsPaused: boolean,
) => {
  const view: BanneretEnrolmentView = {
    state: "configured",
    workspaceId: "company",
    relayOrigin: origin,
  };
  const signedChat: RelayEnrolment["signedChat"] = () =>
    Effect.succeed({
      status: 200,
      etag: undefined,
      bytes: new Uint8Array(),
      body: { agentsPaused, companyPaused: false },
    });
  const relay = {
    origin,
    signedChat,
    status: Effect.succeed(view),
    pauseSupport: Effect.succeed(true),
  } as unknown as RelayEnrolment;
  return PauseWorkspace.layer.pipe(
    Layer.provideMerge(layerProjectService),
    Layer.provideMerge(ProjectEnrichment.layer),
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(RepositoryIdentityResolver, { resolve }),
        Layer.succeed(ProjectFaviconResolver, {
          invalidate: () => Effect.void,
          resolvePath: () => Effect.succeed(null),
        }),
        Layer.mock(WorkspacePaths.WorkspacePaths)({
          normalizeWorkspaceRoot: (root) => Effect.succeed(root),
        }),
        Layer.succeed(ServerEnvironmentIdentity, {
          getEnvironmentId: Effect.succeed(EnvironmentId.make("local")),
        }),
      ),
    ),
    Layer.provideMerge(
      Layer.succeed(BanneretEnrolment, {
        ...BanneretEnrolment.defaultValue(),
        list: Effect.succeed([view]),
        relay: () => Effect.succeed(relay),
      }),
    ),
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provide(ServerSettings.layerTest()),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "pause-workspace-" })),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
};

const seedProjects = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  for (const { id, root } of [
    { id: companyProject, root: companyRoot },
    { id: personalProject, root: personalRoot },
  ]) {
    yield* sql`INSERT INTO projection_projects (
      project_id, workspace_root, title, scripts_json, created_at, updated_at, auto_pull
    ) VALUES (${id}, ${root}, ${id}, '[]', '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z', 0)`;
  }
});

it.effect(
  "holds a cold company project, then applies the relay pause once its identity resolves",
  () =>
    Effect.gen(function* () {
      const releaseIdentity = yield* Deferred.make<void>();
      yield* Effect.gen(function* () {
        yield* seedProjects;
        yield* Workspaces.put({
          workspaces: [
            {
              id: "company",
              kind: "enterprise",
              name: "Company",
              projectKeys: [`repo:${repositoryKey}`],
              relay: { origin, displayName: "Company" },
              updatedAt: "2026-10-01T00:00:00.000Z",
            },
          ],
        });
        const pause = yield* makePauseStore;
        const start = () => Effect.succeed("started");
        const startCompany = pause.workflowStart(companyProject, start);
        expect(yield* Effect.flip(startCompany())).toMatchObject({
          message: "Waiting for the relay to report its pause state.",
        });

        const enrichment = yield* ProjectEnrichment.ProjectEnrichmentService;
        yield* Deferred.succeed(releaseIdentity, undefined);
        yield* enrichment.readRepositoryIdentity(companyRoot);
        expect(yield* Effect.flip(startCompany())).toMatchObject({
          message: "Automatic work is paused.",
        });

        yield* enrichment.readRepositoryIdentity(personalRoot);
        expect(yield* pause.workflowStart(personalRoot, start)()).toBe("started");
      }).pipe(
        Effect.provide(
          layer(
            (root) =>
              root === companyRoot
                ? Deferred.await(releaseIdentity).pipe(
                    Effect.as({
                      canonicalKey: repositoryKey,
                      locator: {
                        source: "git-remote",
                        remoteName: "origin",
                        remoteUrl: "https://github.com/acme/company.git",
                      },
                      rootPath: companyRoot,
                    }),
                  )
                : Effect.succeed(null),
            true,
          ),
        ),
      );
    }),
);

it.effect.each(["malformed", "unreadable"] as const)(
  "holds automatic work when the workspace file is %s and retries after it is removed",
  (problem) =>
    Effect.gen(function* () {
      yield* seedProjects;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const file = yield* Workspaces.workspacesFilePath;
      yield* fs.makeDirectory(path.dirname(file), { recursive: true });
      if (problem === "malformed") yield* fs.writeFileString(file, "{invalid json");
      else yield* fs.makeDirectory(file);

      const pause = yield* makePauseStore;
      const projectScope = yield* PauseWorkspace.PauseWorkspace;
      const task = { projectId: personalProject };
      const run = Effect.succeed("started");
      const attempt = pause.scheduledRun("scheduled", run, task, undefined);
      expect(yield* attempt).toEqual({ task, threadId: null, dispatchFailed: false });
      expect(yield* Effect.flip(pause.workflowStart(personalProject, () => run)())).toMatchObject({
        message: "Waiting for the relay to report its pause state.",
      });
      expect(yield* pause.scheduledRun("manual", run, task, undefined)).toBe("started");

      yield* fs.rename(file, file + ".unavailable");
      expect(yield* projectScope(personalProject)).toBeNull();
      expect(yield* attempt).toBe("started");
    }).pipe(Effect.provide(layer(() => Effect.succeed(null), false))),
);
