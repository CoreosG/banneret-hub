import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type ElsewhereOwners,
  type ManagedPolicySummary,
  type OrchestrationProjectShell,
  type OrchestrationV2AppThread,
  type RuntimeMode,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { ServerConfig } from "../../config.ts";
import { ServerEnvironment } from "../../environment/ServerEnvironment.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as RuntimePolicy from "../../orchestration-v2/RuntimePolicy.ts";
import { ProjectEnrichmentService } from "../../project/ProjectEnrichmentService.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import * as ProviderInstanceRegistry from "../../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as WorkspaceFolders from "../../workspace/WorkspaceFolders.ts";
import { put } from "../Workspaces.ts";
import { ownedSources, writeSavedOwnership } from "./ownership.ts";

const environmentId = EnvironmentId.make("shell-reach");
const ORIGIN = "https://relay.example.test";
const companyProject = ProjectId.make("project:company");
const personalProject = ProjectId.make("project:personal");
const unlistedProject = ProjectId.make("project:unlisted");
const instanceId = ProviderInstanceId.make("codex");

const layerHost = Layer.mergeAll(
  Layer.mock(ProjectService)({
    getShell: (id) =>
      Effect.succeed(
        id === unlistedProject
          ? Option.none()
          : Option.some({
              workspaceRoot: id === companyProject ? "/company" : "/personal",
              repositoryIdentity: null,
            } as OrchestrationProjectShell),
      ),
  }),
  Layer.mock(ProjectEnrichmentService)({ readRepositoryIdentity: () => Effect.succeed(null) }),
  Layer.mock(ServerEnvironment)({ getEnvironmentId: Effect.succeed(environmentId) }),
  ServerConfig.layerTest(process.cwd(), { prefix: "shell-reach-" }),
).pipe(Layer.provideMerge(NodeServices.layer), Layer.provideMerge(NodeCrypto.layer));

const layerPolicy = (managed?: ManagedPolicySummary) =>
  RuntimePolicy.layerFromProjectStore.pipe(
    Layer.provide(ServerSettings.layerTest({}, managed)),
    Layer.provide(
      Layer.mock(WorkspaceFolders.WorkspaceFolders)({
        forThread: () => Effect.succeed({ folders: [], extraRoots: [] }),
      }),
    ),
    Layer.provide(
      Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
        getInstance: () => Effect.undefined,
      }),
    ),
    Layer.provide(Layer.mock(ProjectStore.ProjectStoreV2)({})),
    Layer.provideMerge(layerHost),
  );

const joinCompany = put({
  workspaces: [
    {
      id: "ent-fixture",
      name: "Example",
      kind: "enterprise",
      updatedAt: "2026-01-01T00:00:00Z",
      projectKeys: [`path:${environmentId}:/company`],
      relay: { origin: ORIGIN, displayName: "Example" },
    },
  ],
});

/** What the relay feed saves for a capabilities body whose tasks source signs in this way. */
const publish = (auth: Record<string, unknown>) => {
  const owners: ElsewhereOwners = {
    tasks: { owner: "external", source: "gateway", title: "Gateway", prefix: "" },
  };
  const body = {
    sources: [
      {
        id: "gateway",
        title: "Gateway",
        url: "https://gateway.example.test/mcp",
        provides: ["tasks"],
        auth,
      },
    ],
  };
  return writeSavedOwnership(ORIGIN, {
    key: `${ORIGIN} m_1`,
    owners,
    sources: ownedSources(body, owners),
  });
};

const resolve = Effect.fn("Test.resolve")(function* (
  runtimeMode: RuntimeMode,
  projectId = companyProject,
) {
  const now = yield* DateTime.now;
  const threadId = ThreadId.make("thread:shell-reach");
  const thread: OrchestrationV2AppThread = {
    createdBy: "user",
    creationSource: "web",
    id: threadId,
    projectId,
    title: "Shell reach",
    providerInstanceId: instanceId,
    modelSelection: { instanceId, model: "test-model" },
    runtimeMode,
    interactionMode: "default",
    branch: null,
    worktreePath: "/work",
    activeProviderThreadId: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
    forkedFrom: null,
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  };
  const policy = yield* RuntimePolicy.RuntimePolicyV2;
  return yield* policy.resolve({ thread, modelSelection: thread.modelSelection });
});

const unlimited = Effect.fn("Test.unlimited")(function* (projectId = companyProject) {
  const policy = yield* resolve("full-access", projectId);
  assert.equal(policy.runtimeMode, "full-access");
  assert.isUndefined(policy.maxRuntimeMode);
});

const refusal = (runtimeMode: RuntimeMode, projectId = companyProject) =>
  resolve(runtimeMode, projectId).pipe(
    Effect.flip,
    Effect.map((error) => error.message),
  );

const LIMITED =
  "Example limits threads to Auto-accept edits. Switch this thread's mode to continue.";

describe("a company server that trusts the machine's network", () => {
  it.effect("leaves Full access alone until the company asks for a supervised shell", () =>
    Effect.gen(function* () {
      yield* unlimited();
      yield* joinCompany;
      yield* unlimited();
      yield* publish({ kind: "none" });
      yield* unlimited();
      // A server that checks each person's own sign-in needs no limit, whatever the relay says.
      yield* publish({ kind: "oauth", supervisedShell: true });
      yield* unlimited();
    }).pipe(Effect.provide(layerPolicy())),
  );

  it.effect("keeps the company's threads out of Full access and Auto", () =>
    Effect.gen(function* () {
      yield* joinCompany;
      yield* publish({ kind: "none", supervisedShell: true });

      assert.equal(yield* refusal("full-access"), LIMITED);
      assert.equal(yield* refusal("auto"), LIMITED);
      for (const mode of ["auto-accept-edits", "approval-required"] as const) {
        const policy = yield* resolve(mode);
        assert.equal(policy.runtimeMode, mode);
        assert.equal(policy.maxRuntimeMode, "auto-accept-edits");
      }
      // The person's own work on the same machine is not the company's.
      yield* unlimited(personalProject);

      // The limit goes once the server asks each person to sign in.
      yield* publish({ kind: "oauth" });
      yield* unlimited();
    }).pipe(Effect.provide(layerPolicy())),
  );

  it.effect("applies the limit when it cannot tell whose thread this is", () =>
    Effect.gen(function* () {
      yield* joinCompany;
      yield* publish({ kind: "none", supervisedShell: true });
      assert.equal(yield* refusal("full-access", unlistedProject), LIMITED);
    }).pipe(Effect.provide(layerPolicy())),
  );

  it.effect("keeps a stricter machine policy", () =>
    Effect.gen(function* () {
      yield* joinCompany;
      yield* publish({ kind: "none", supervisedShell: true });
      const policy = yield* resolve("approval-required");
      assert.equal(policy.maxRuntimeMode, "approval-required");
    }).pipe(
      Effect.provide(
        layerPolicy({
          organization: "IT",
          lockedSettings: [],
          limits: { maxRuntimeMode: "approval-required" },
        }),
      ),
    ),
  );
});
