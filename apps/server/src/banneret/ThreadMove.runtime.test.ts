import { FetchHttpClient } from "effect/http";
// Moving a thread against the real orchestrator: the commands a move is made of, with nothing
// about the thread's own commands mocked. The harness repeats the one in runtimeLayer.test.ts.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  EventId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type ModelSelection,
} from "@t3tools/contracts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import * as McpSessionRegistryTestkit from "../mcp/McpSessionRegistry.testkit.ts";
import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import * as GitWorkflow from "../git/GitWorkflowService.ts";
import { CodexProviderCapabilitiesV2 } from "../orchestration-v2/Adapters/CodexAdapterV2.ts";
import * as EffectOutbox from "../orchestration-v2/EffectOutbox.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import { layerNoTaskFolders } from "../orchestration-v2/ProviderTurnStartService.testkit.ts";
import * as RuntimeLayer from "../orchestration-v2/runtimeLayer.ts";
import * as ThreadCommandExecutor from "../orchestration-v2/ThreadCommandExecutor.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProjectSetupScriptRunner from "../project/ProjectSetupScriptRunner.ts";
import * as ModelManifest from "../provider/ModelManifest.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import { cleanUpThreadScratchFolder } from "./scratchFolderCleanup.ts";
import { copy, move } from "./ThreadMove.ts";

const layerPlatform = Layer.mergeAll(
  Layer.mock(ProjectSetupScriptRunner.ProjectSetupScriptRunner)({
    runForThread: () => Effect.succeed({ status: "no-script" }),
  }),
  Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, FetchHttpClient.layer),
  Layer.mock(SourceControlProviderRegistry.SourceControlProviderRegistry)({
    resolveLink: () => Effect.die("unused title link"),
  }),
);
const layerConfig = ServerConfig.layerTest(process.cwd(), { prefix: "thread-move-runtime-" });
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
    openSession: () => Effect.die("sessions are not used here"),
  } as ProviderAdapter.ProviderAdapterV2["Service"],
  textGeneration: {} as ProviderInstance["textGeneration"],
} satisfies ProviderInstance;

const layerOrchestrator = Layer.mergeAll(
  RuntimeLayer.layer,
  RuntimeLayer.layerEventSink,
  ProjectStore.layer,
  ProjectionStore.layer,
  EffectOutbox.layer,
  ThreadCommandExecutor.layer,
).pipe(
  Layer.provide(McpSessionRegistryTestkit.layer),
  Layer.provide(McpProviderSessions.layer),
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
      Layer.mock(GitWorkflow.GitWorkflowService)({
        pruneWorktrees: () => Effect.void,
        createWorktree: () => Effect.succeed({} as never),
      }),
      layerNoTaskFolders,
    ),
  ),
  Layer.provide(Layer.mock(ProjectService.ProjectService)({ getById: () => Effect.succeedNone })),
  Layer.provideMerge(layerPlatform),
);

const APP = ProjectId.make("move-runtime-app");
const OTHER = ProjectId.make("move-runtime-other");
const SCRATCH = ProjectId.make("move-runtime-scratch");
const roots = new Map([
  [APP, "/tmp/move-runtime/app"],
  [OTHER, "/tmp/move-runtime/other"],
  [SCRATCH, "/tmp/move-runtime/scratch"],
]);
const projects = [...roots].map(([id, workspaceRoot]) => ({
  id,
  title: id,
  workspaceRoot,
  deletedAt: null,
}));

/** The orchestrator moves a thread only into a folder that is there. */
const makeRoots = Effect.flatMap(FileSystem.FileSystem, (fs) =>
  Effect.forEach(roots.values(), (root) => fs.makeDirectory(root, { recursive: true })),
);

/** How the real folder names carry a thread id. */
const normalized = (threadId: string) => threadId.toLowerCase().replace(/[^a-z0-9]/g, "");

/** What the move reads about projects and folders; the thread side is the real orchestrator. */
const layerAround = Layer.mergeAll(
  Layer.mock(ServerEnvironment)({ getEnvironmentId: Effect.succeed(EnvironmentId.make("local")) }),
  Layer.mock(ProjectService.ProjectService)({
    getById: (id) =>
      Effect.succeed(Option.fromNullishOr(projects.find((project) => project.id === id)) as never),
    getShell: (id) =>
      Effect.succeed(Option.fromNullishOr(projects.find((project) => project.id === id)) as never),
    listShells: () => Effect.succeed(projects as never),
  }),
  Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
    namedProjectsRoot: "/projects",
    ensureScratchProject: Effect.succeed({ projectId: SCRATCH }),
    isScratchProject: (id) => Effect.succeed(id === SCRATCH),
    scratchRoot: Effect.succeedSome(roots.get(SCRATCH)!),
    folderForThread: ({ threadId }) =>
      Effect.succeedSome(`${roots.get(SCRATCH)}/2026-01-01-${normalized(threadId)}`),
  }),
  Layer.mock(ScheduledTaskService.ScheduledTaskService)({ moveThreadTasks: () => Effect.void }),
  Layer.mock(ServerSettings.ServerSettingsService)({
    getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
  }),
);

it.layer(layerOrchestrator)("moving a thread against the real orchestrator", (it) => {
  it.effect("changes the folder and the project, and keeps the thread", () =>
    Effect.gen(function* () {
      yield* makeRoots;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const store = yield* ProjectStore.ProjectStoreV2;
      for (const project of projects)
        yield* store.apply({
          sequence: 0,
          eventId: EventId.make(`seed:${project.id}`),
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
      const threadId = ThreadId.make("move-runtime-thread");
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("move-runtime-create"),
        threadId,
        projectId: APP,
        title: "Plan the menu",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: "feature",
        worktreePath: null,
      });
      const shell = () => orchestrator.getThreadShell(threadId);
      const around = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        effect.pipe(Effect.provide(layerAround));

      yield* around(move({ threadId, projectId: OTHER }));
      assert.deepEqual(
        [(yield* shell())?.projectId, (yield* shell())?.worktreePath, (yield* shell())?.branch],
        [OTHER, null, null],
      );

      // No project keeps the folder the thread works in: here, the project's root.
      yield* around(move({ threadId, projectId: null }));
      assert.equal((yield* shell())?.projectId, SCRATCH);
      assert.equal((yield* shell())?.worktreePath, roots.get(OTHER));

      yield* around(move({ threadId, projectId: APP }));
      assert.deepEqual([(yield* shell())?.projectId, (yield* shell())?.worktreePath], [APP, null]);
      assert.equal((yield* shell())?.title, "Plan the menu");

      // A move that stopped after its folder step is finished by asking again, for each way it can go.
      const folderStep = (worktreePath: string) =>
        orchestrator.dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make(`move-runtime-folder:${worktreePath}`),
          threadId,
          worktreePath,
          branch: null,
        });
      yield* folderStep(roots.get(OTHER)!);
      yield* around(move({ threadId, projectId: OTHER }));
      assert.deepEqual(
        [(yield* shell())?.projectId, (yield* shell())?.worktreePath],
        [OTHER, null],
      );

      const own = `${roots.get(SCRATCH)}/2026-01-01-${normalized(threadId)}`;
      yield* folderStep(own);
      yield* around(move({ threadId, projectId: null }));
      assert.deepEqual(
        [(yield* shell())?.projectId, (yield* shell())?.worktreePath],
        [SCRATCH, own],
      );

      yield* folderStep(roots.get(APP)!);
      yield* around(move({ threadId, projectId: APP }));
      assert.deepEqual([(yield* shell())?.projectId, (yield* shell())?.worktreePath], [APP, null]);
    }),
  );

  it.effect(
    "a deleted thread's empty No project folder goes, unless it is shared or not its own",
    () =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const fs = yield* FileSystem.FileSystem;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "scratch-delete-runtime-" });
        const first = ThreadId.make("delete-runtime-first");
        const folder = `${root}/2026-01-01-notes-${normalized(first).slice(-8)}`;
        yield* fs.makeDirectory(folder);
        const create = (threadId: ThreadId, worktreePath = folder) =>
          orchestrator.dispatch({
            type: "thread.create",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make(`delete-runtime-create:${threadId}`),
            threadId,
            projectId: SCRATCH,
            title: "Scratch notes",
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath,
          });
        // Each delete hands the cleanup the thread from its own event, as the Hub's listener does.
        const deleteAndClean = Effect.fn(function* (threadId: ThreadId, worktreePath = folder) {
          const { storedEvents } = yield* orchestrator.dispatch({
            type: "thread.delete",
            commandId: CommandId.make(`delete-runtime-delete:${threadId}`),
            threadId,
          });
          const deleted = storedEvents.find(({ event }) => event.type === "thread.deleted")?.event;
          assert.equal(deleted?.type, "thread.deleted");
          if (deleted?.type !== "thread.deleted") return;
          assert.equal(deleted.payload.worktreePath, worktreePath);
          yield* cleanUpThreadScratchFolder(deleted.payload).pipe(
            Effect.provide(
              Layer.mergeAll(
                Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
                  namedProjectsRoot: "/projects",
                  scratchRoot: Effect.succeedSome(root),
                }),
                Layer.mock(ProjectService.ProjectService)({
                  getByWorkspaceRoot: () => Effect.succeedNone,
                }),
              ),
            ),
          );
        });
        const second = ThreadId.make("delete-runtime-second");
        yield* create(first);
        yield* create(second);
        // The owner, named in the folder, is deleted while another thread still works there: it stays.
        yield* deleteAndClean(first);
        assert.isTrue(yield* fs.exists(folder));
        // A delete removes only a folder named for that thread, so the other thread's delete keeps it.
        yield* deleteAndClean(second);
        assert.isTrue(yield* fs.exists(folder));
        const alone = ThreadId.make("delete-runtime-alone");
        const own = `${root}/2026-01-01-notes-${normalized(alone).slice(-8)}`;
        yield* fs.makeDirectory(own);
        yield* create(alone, own);
        yield* deleteAndClean(alone, own);
        assert.isFalse(yield* fs.exists(own));
      }).pipe(Effect.scoped),
  );

  it.effect("a thread that leaves No project takes its empty folder along, never its files", () =>
    Effect.gen(function* () {
      yield* makeRoots;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "scratch-move-runtime-" });
      const scratchAt = Layer.mergeAll(
        layerAround,
        Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
          namedProjectsRoot: "/projects",
          isScratchProject: (id) => Effect.succeed(id === SCRATCH),
          scratchRoot: Effect.succeedSome(root),
        }),
        Layer.mock(ProjectService.ProjectService)({
          getById: (id) =>
            Effect.succeed(
              Option.fromNullishOr(projects.find((project) => project.id === id)) as never,
            ),
          getShell: (id) =>
            Effect.succeed(
              Option.fromNullishOr(projects.find((project) => project.id === id)) as never,
            ),
          listShells: () => Effect.succeed(projects as never),
          getByWorkspaceRoot: () => Effect.succeedNone,
        }),
      );
      const leave = Effect.fn(function* (name: string, keep?: string) {
        const threadId = ThreadId.make(`leave-runtime-${name}`);
        const folder = `${root}/2026-01-01-notes-${normalized(threadId).slice(-8)}`;
        yield* fs.makeDirectory(keep === undefined ? folder : `${folder}/${keep}`, {
          recursive: true,
        });
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`leave-runtime-create:${threadId}`),
          threadId,
          projectId: SCRATCH,
          title: "Scratch notes",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: folder,
        });
        yield* move({ threadId, projectId: APP }).pipe(Effect.provide(scratchAt));
        assert.equal((yield* orchestrator.getThreadShell(threadId))?.projectId, APP);
        return yield* fs.exists(folder);
      });
      assert.isFalse(yield* leave("empty"));
      // Installed packages let the thread move, but they are the person's, so the folder stays.
      assert.isTrue(yield* leave("packages", "node_modules"));
    }).pipe(Effect.scoped),
  );

  it.effect("copy refuses with the right message when the thread has no completed turn", () =>
    Effect.gen(function* () {
      yield* makeRoots;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const store = yield* ProjectStore.ProjectStoreV2;
      for (const project of projects)
        yield* store.apply({
          sequence: 0,
          eventId: EventId.make(`seed:copy-no-run:${project.id}`),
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
      const threadId = ThreadId.make("copy-runtime-no-run");
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("copy-runtime-no-run-create"),
        threadId,
        projectId: APP,
        title: "No run thread",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      // The thread was just created with no turns. Copy must fail with the user-readable message.
      const error = yield* Effect.flip(
        copy({ threadId, projectId: OTHER }).pipe(Effect.provide(layerAround)),
      );
      assert.include(error.message, "no completed turn");
      // The original must be untouched.
      const original = yield* orchestrator.getThreadShell(threadId);
      assert.equal(original?.projectId, APP);
    }),
  );
});
