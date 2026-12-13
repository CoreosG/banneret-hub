import { FetchHttpClient } from "effect/http";
// What a session started by the real runtime layer gets, under the company's locks and the person's
// own switches. The harness repeats the one in ThreadMove.runtime.test.ts.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ThreadId,
  type BanneretFeaturePolicy,
  type ModelSelection,
} from "@t3tools/contracts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { vi } from "vite-plus/test";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as CheckpointStore from "../../checkpointing/CheckpointStore.ts";
import * as ServerConfig from "../../config.ts";
import * as GitWorkflow from "../../git/GitWorkflowService.ts";
import * as McpSessionRegistryTestkit from "../../mcp/McpSessionRegistry.testkit.ts";
import { CodexProviderCapabilitiesV2 } from "../../orchestration-v2/Adapters/CodexAdapterV2.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as ProviderSessionManager from "../../orchestration-v2/ProviderSessionManager.ts";
import { layerNoTaskFolders } from "../../orchestration-v2/ProviderTurnStartService.testkit.ts";
import * as RuntimeLayer from "../../orchestration-v2/runtimeLayer.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as ProjectSetupScriptRunner from "../../project/ProjectSetupScriptRunner.ts";
import * as ModelManifest from "../../provider/ModelManifest.ts";
import * as ProviderInstanceRegistry from "../../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as SourceControlProviderRegistry from "../../sourceControl/SourceControlProviderRegistry.ts";
import * as VcsDriverRegistry from "../../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../../vcs/VcsProcess.ts";
import { Features } from "../Features.ts";
import { sandboxPolicyFixture } from "../lease/leaseTracker.testkit.ts";
import { BanneretEnrolment, type RelayEnrolment } from "../relay/Enrolment.ts";
import { external, ORIGIN } from "../sources/company.testkit.ts";
import { writeSavedOwnership } from "../sources/ownership.ts";
import { put } from "../Workspaces.ts";

/** The environment McpSessionRegistry.testkit.ts issues for. */
const environment = "environment:mcp-test";
const COMPANY = ProjectId.make("session-start-company");
const PERSONAL = ProjectId.make("session-start-personal");
const SOLO = ProjectId.make("session-start-solo");
const roots = new Map([
  [COMPANY, "/tmp/session-start/company"],
  [SOLO, "/tmp/session-start/solo"],
  [PERSONAL, "/tmp/session-start/personal"],
]);
const projects = [...roots].map(([id, workspaceRoot]) => ({
  id,
  title: id,
  workspaceRoot,
  repositoryIdentity: null,
  deletedAt: null,
}));
const findProject = (id: ProjectId) =>
  Effect.succeed(Option.fromNullishOr(projects.find((project) => project.id === id)) as never);

/** The company's feature policy, as its enrolment reports it. */
let featurePolicy: BanneretFeaturePolicy | undefined;
const layerEnrolment = Layer.succeed(BanneretEnrolment, {
  ...BanneretEnrolment.defaultValue(),
  relay: () => Effect.succeed(sandboxPolicyFixture() as unknown as RelayEnrolment),
  status: () =>
    Effect.sync(() => ({
      ...(featurePolicy !== undefined && { featurePolicy }),
      state: "configured" as const,
      workspaceId: "ent-fixture",
      relayOrigin: ORIGIN,
      machineId: "m_1",
      label: "machine-a",
      me: {
        id: "member-1",
        login: "member-1",
        admission: "member" as const,
        permissions: [],
        role: { id: "staff", name: "Staff" },
      },
    })),
});

const modelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.4",
} satisfies ModelSelection;
const driver = ProviderDriverKind.make("codex");
const providerInstance = {
  instanceId: modelSelection.instanceId,
  driverKind: driver,
  continuationIdentity: { driverKind: driver, continuationKey: "codex:test" },
  displayName: "Codex test",
  enabled: true,
  snapshot: { getSnapshot: Effect.succeed({}) } as unknown as ProviderInstance["snapshot"],
  orchestrationAdapter: {
    instanceId: modelSelection.instanceId,
    driver,
    getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
    // The session's MCP set is ready before the provider starts, which is all these tests read.
    openSession: () => Effect.die("no provider here"),
  } as ProviderAdapter.ProviderAdapterV2["Service"],
  textGeneration: {} as ProviderInstance["textGeneration"],
} satisfies ProviderInstance;

const layerPlatform = Layer.mergeAll(
  Layer.mock(ProjectSetupScriptRunner.ProjectSetupScriptRunner)({
    runForThread: () => Effect.succeed({ status: "no-script" }),
  }),
  Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, FetchHttpClient.layer),
  Layer.mock(SourceControlProviderRegistry.SourceControlProviderRegistry)({
    resolveLink: () => Effect.die("unused title link"),
  }),
);
const layerConfig = ServerConfig.layerTest(process.cwd(), { prefix: "session-start-runtime-" });

const layerRuntime = Layer.mergeAll(RuntimeLayer.layer, ProjectStore.layer).pipe(
  Layer.provide(McpSessionRegistryTestkit.layer),
  Layer.provideMerge(McpProviderSessions.layer),
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(
    CheckpointStore.layer.pipe(
      Layer.provide(
        VcsDriverRegistry.layer.pipe(
          Layer.provide(VcsProcess.layer),
          Layer.provide(layerConfig),
          Layer.provide(layerPlatform),
        ),
      ),
    ),
  ),
  Layer.provideMerge(layerConfig),
  Layer.provide(ServerSettings.layerTest()),
  Layer.provide(
    Layer.merge(
      ModelManifest.layerTest,
      Layer.succeed(ProviderInstanceRegistry.ProviderInstanceRegistry, {
        getInstance: (instanceId) =>
          Effect.succeed(instanceId === providerInstance.instanceId ? providerInstance : undefined),
        listInstances: Effect.succeed([providerInstance]),
        listUnavailable: Effect.succeed([]),
        streamChanges: Stream.empty,
        subscribeChanges: Effect.never,
      }),
    ),
  ),
  Layer.provide(
    Layer.merge(
      Layer.mock(GitWorkflow.GitWorkflowService)({ pruneWorktrees: () => Effect.void }),
      layerNoTaskFolders,
    ),
  ),
  Layer.provide(
    Layer.mock(ProjectService.ProjectService)({ getById: findProject, getShell: findProject }),
  ),
  Layer.provideMerge(layerEnrolment),
  Layer.provideMerge(layerPlatform),
);

/** Starts a session for a new thread in the project and returns the plugins it was given. */
const startSession = Effect.fn("Test.startSession")(function* (name: string, projectId: ProjectId) {
  yield* put({
    workspaces: [
      {
        id: "ent-fixture",
        name: "Example",
        kind: "enterprise",
        updatedAt: "2026-01-01T00:00:00Z",
        projectKeys: [`path:${environment}:${roots.get(COMPANY)}`],
        relay: { origin: ORIGIN, displayName: "Example" },
      },
      {
        id: "solo-fixture",
        name: "Side project",
        kind: "solo",
        updatedAt: "2026-01-01T00:00:00Z",
        projectKeys: [`path:${environment}:${roots.get(SOLO)}`],
      },
    ],
  });
  yield* writeSavedOwnership(ORIGIN, {
    key: `${ORIGIN} m_1`,
    owners: { tasks: external("fixture-gw") },
    sources: [
      {
        id: "fixture-gw",
        title: "Example gateway",
        url: "https://mcp.fixture.test/mcp",
        prefix: "fixture_",
        provides: ["tasks"],
        auth: "none",
      },
    ],
  });
  const store = yield* ProjectStore.ProjectStoreV2;
  const project = projects.find((entry) => entry.id === projectId)!;
  yield* store.apply({
    sequence: 0,
    eventId: EventId.make(`seed:${name}`),
    aggregateKind: "project",
    aggregateId: project.id,
    occurredAt: "2026-01-01T00:00:00.000Z",
    commandId: null,
    causationEventId: null,
    correlationId: null,
    metadata: {},
    type: "project.created",
    payload: {
      projectId: project.id,
      title: project.title,
      workspaceRoot: project.workspaceRoot,
      defaultModelSelection: null,
      scripts: [],
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
  });
  const threadId = ThreadId.make(name);
  yield* (yield* Orchestrator.OrchestratorV2).dispatch({
    type: "thread.create",
    createdBy: "user",
    creationSource: "web",
    commandId: CommandId.make(`${name}-create`),
    threadId,
    projectId,
    title: name,
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
  });
  const set = vi.spyOn(yield* McpProviderSessions.McpProviderSessions, "set");
  yield* Effect.addFinalizer(() => Effect.sync(() => set.mockRestore()));
  yield* (
    (yield* ProviderSessionManager.ProviderSessionManagerV2)
      .open({
        threadId,
        providerSessionId: ProviderSessionId.make(name),
        modelSelection,
        runtimePolicy: {
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
        },
      })
      // The session must take its switches from the runtime layer, not from whoever asks for it.
      .pipe(Effect.provideService(Features, Features.defaultValue()), Effect.exit)
  );
  return set.mock.calls.findLast(([session]) => session.threadId === threadId)![0].soloPlugins!;
});

/** The person's own switch for one of their workspaces, as the settings screen saves it. */
const choose = (workspaceId: string, feature: "plugins" | "providerIntegrations", on: boolean) =>
  Effect.flatMap(Features, (features) => features.set({ workspaceId, feature, enabled: on }));

/** Installs one plugin in the Solo workspace, as adding it in settings does. */
const installSoloPlugin = Effect.gen(function* () {
  const secrets = yield* ServerSecretStore.make;
  yield* secrets.set(
    // "solo-plugins-" and the SHA-256 of the workspace id.
    "solo-plugins-b8cdf0aa02d12879085aa1f1eefbbda4cc71c0ab7319cb8fb4851e7f9d73aa00",
    new TextEncoder().encode(
      '[{"manifest":{"source":"notes","description":"Notes","auth":"service","capabilities":["search"]},"endpoint":"https://plugin.fixture.test/mcp","token":"fixture"}]',
    ),
  );
});

it.layer(layerRuntime)("a session started by the runtime layer", (it) => {
  it.effect("gets a company's servers when the company locks nothing", () =>
    Effect.gen(function* () {
      featurePolicy = {};

      const plugins = yield* startSession("unlocked", COMPANY);

      expect(plugins.companyWorkspace).toBe(true);
      expect(Object.keys(plugins.pluginClaude!)).toEqual(["co-fixture-gw"]);
    }),
  );

  it.effect.each(["plugins", "providerIntegrations"] as const)(
    "gets no company servers when the company locks %s off",
    (feature) =>
      Effect.gen(function* () {
        featurePolicy = { [feature]: { enabled: false } };

        const plugins = yield* startSession(`locked-${feature}`, COMPANY);

        expect(plugins.companyWorkspace).toBe(true);
        expect(plugins.pluginClaude).toEqual({});
      }),
  );

  it.effect.each(["plugins", "providerIntegrations"] as const)(
    "gets no company servers while the person has %s switched off",
    (feature) =>
      Effect.gen(function* () {
        featurePolicy = {};
        yield* startSession(`before-${feature}`, COMPANY);
        yield* choose("ent-fixture", feature, false);

        const off = yield* startSession(`own-off-${feature}`, COMPANY);
        yield* choose("ent-fixture", feature, true);
        const on = yield* startSession(`own-on-${feature}`, COMPANY);

        expect(off.companyWorkspace).toBe(true);
        expect(off.pluginClaude).toEqual({});
        expect(Object.keys(on.pluginClaude!)).toEqual(["co-fixture-gw"]);
      }),
  );

  it.effect("gives a Solo workspace its plugins only while the person has them switched on", () =>
    Effect.gen(function* () {
      yield* installSoloPlugin;
      const before = yield* startSession("solo-before", SOLO);
      yield* choose("solo-fixture", "plugins", false);

      const off = yield* startSession("solo-off", SOLO);
      yield* choose("solo-fixture", "plugins", true);
      const on = yield* startSession("solo-on", SOLO);

      expect(Object.keys(before.pluginClaude!)).toEqual(["banneret-plugin-notes"]);
      expect(off.pluginClaude).toEqual({});
      expect(Object.keys(on.pluginClaude!)).toEqual(["banneret-plugin-notes"]);
    }),
  );

  it.effect("keeps a personal chat personal under a company's locks", () =>
    Effect.gen(function* () {
      featurePolicy = { plugins: { enabled: false } };

      const plugins = yield* startSession("personal", PERSONAL);

      expect(plugins.companyWorkspace).toBe(false);
      expect(plugins.pluginClaude).toEqual({});
    }),
  );
});
