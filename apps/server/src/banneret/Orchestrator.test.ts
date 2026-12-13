import { VerifiedInputAuthor } from "./messageProvenance.ts";
import { Features } from "./Features.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  AuthSessionId,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProjectId,
  ThreadId,
  TASK_LEASE_WS_METHODS,
  type OrchestrationProjectShell,
  ProviderInstanceId,
  type ModelSelection,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import {
  ThreadLaunchService,
  type ThreadLaunchResult,
} from "../orchestration-v2/ThreadLaunchService.ts";
import {
  ThreadManagementService,
  type ThreadManagementSendInput,
  type ThreadManagementSendResult,
} from "../orchestration-v2/ThreadManagementService.ts";
import { OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import { ProjectEnrichmentService } from "../project/ProjectEnrichmentService.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import { ScheduledTaskService } from "../scheduledTasks/ScheduledTaskService.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { selection as selectOrchestrator, sendTask } from "./Orchestrator.ts";
import * as Workspaces from "./Workspaces.ts";
import { isVerifiedPersonSession } from "./personSession.ts";
import { readDesignations, saveDesignations } from "./OrchestratorState.ts";
import { readScratchWorkspaceId } from "./ScratchOwnership.ts";
import * as LeaseService from "./lease/LeaseService.ts";
import * as CommentEdits from "./lease/CommentEdits.ts";
import {
  commentEdits,
  enrolledAs,
  leaseTrackerLayer,
  ME,
  newTracker,
  ref,
} from "./lease/leaseTracker.testkit.ts";

import { isForeignOrganizationTarget, orchestratorHandler } from "./agents/threadHandlers.ts";
import { WorkspacePolicySource } from "./workspacePolicy.ts";
import { everyToolAsks } from "./safeguards.testkit.ts";

const selection: typeof selectOrchestrator = (input, asker, session, expectedHolder) =>
  selectOrchestrator(input, asker ?? "person", session, expectedHolder);

it.effect(
  "routes a confirmed claim once through the project, the main or a new scratch main",
  () => {
    const messages: ThreadManagementSendInput[] = [];
    const launches: ProjectId[] = [];
    const tracker = newTracker();
    const projectId = ProjectId.make("repo");
    const scratch = ProjectId.make("scratch");
    const first = ThreadId.make("one");
    const second = ThreadId.make("two");
    const main = ThreadId.make("main");
    const created = ThreadId.make("created");
    const modelSelection = liveThreadShell(first).modelSelection;
    const savedDefault: ModelSelection | null = modelSelection;
    const providers = [provider(modelSelection.instanceId, [modelSelection.model])];
    const { relayOrigin } = ref;
    const project = {
      id: projectId,
      workspaceRoot: "/repo",
      repositoryIdentity: {
        canonicalKey: "github.com/" + ref.scope,
        locator: {
          source: "git-remote",
          remoteName: "origin",
          remoteUrl: "https://github.com/" + ref.scope,
        },
        rootPath: "/repo",
        displayName: ref.scope,
      },
    } as OrchestrationProjectShell;
    const infra = Layer.mergeAll(
      enrolledAs(ME),
      // A move out of No project reads the threads before it clears the old folder.
      Layer.mock(OrchestratorV2)({}),
      leaseTrackerLayer(tracker),
      Layer.succeed(CommentEdits.CommentEdits, commentEdits(tracker)),
      Layer.mock(ServerEnvironment)({
        getEnvironmentId: Effect.succeed(EnvironmentId.make("local")),
      }),
      Layer.mock(ProjectService)({
        listShells: () => Effect.succeed([project]),
        getShell: () => Effect.succeedNone,
      }),
      Layer.mock(ProjectEnrichmentService)({
        readRepositoryIdentity: () => Effect.succeed(null),
      }),
      Layer.mock(ManagedProjectFolders)({
        namedProjectsRoot: "/projects",
        ensureScratchProject: Effect.succeed({ projectId: scratch }),
        isScratchProject: (id) => Effect.succeed(id === scratch),
      }),
      Layer.mock(ScheduledTaskService)({}),
      Layer.mock(ProviderRegistry)({ getProviders: Effect.succeed(providers) }),
      Layer.mock(ServerSettingsService)({
        getSettings: Effect.succeed({
          ...DEFAULT_SERVER_SETTINGS,
          defaultModelSelection: savedDefault,
        }),
      }),
      Layer.mock(ThreadLaunchService)({
        launch: (input) =>
          Effect.sync(() => {
            launches.push(input.projectId);
            expect(input.modelSelection).toEqual(modelSelection);
            return { threadId: created } as ThreadLaunchResult;
          }),
      }),
      Layer.mock(ThreadManagementService)({
        getThreadShell: (id) =>
          Effect.succeed({
            ...liveThreadShell(id),
            projectId: id === created || id === main ? scratch : projectId,
          }),
        sendToThread: (input) =>
          Effect.sync(() => {
            messages.push(input);
            return {} as ThreadManagementSendResult;
          }),
      }),
    );
    const set = (threadId: ThreadId | null, project?: ProjectId) =>
      selection({
        action: "set",
        relayOrigin,
        threadId,
        replace: "keep",
        ...(project ? { projectId: project } : {}),
      });
    const take = LeaseService.rpcHandlers[TASK_LEASE_WS_METHODS.take];
    const release = () =>
      LeaseService.rpcHandlers[TASK_LEASE_WS_METHODS.release]({
        ...ref,
        reason: "handing_over",
        note: "Next: review",
        freeToContinue: true,
      });
    return Effect.gen(function* () {
      yield* Workspaces.put({
        workspaces: [
          {
            id: "company",
            name: "Company",
            kind: "enterprise",
            updatedAt: "2026-11-20T00:00:00Z",
            projectKeys: ["path:local:/repo"],
            relay: { origin: relayOrigin, displayName: "Company" },
          },
        ],
      });
      yield* saveDesignations("company", { main, projects: {} });
      expect(yield* readScratchWorkspaceId(main)).toBe("company");
      expect(yield* readScratchWorkspaceId(created)).toBeNull();
      yield* set(first, projectId);
      expect((yield* set(second, projectId)).projects).toEqual({ repo: second });
      yield* set(first);
      expect((yield* set(main)).main).toBe(main);
      const withHandoff = {
        ...ref,
        handoffTaskId: "task-7",
        choice: { kind: "send_to_orchestrator" as const },
      };
      expect((yield* take(withHandoff)).destination).toMatchObject({
        kind: "sent",
        threadId: second,
      });
      yield* release();
      yield* selection({ action: "set", relayOrigin, projectId, threadId: null }, "person");
      expect((yield* selection({ action: "get", relayOrigin })).projects).toEqual({});
      expect((yield* take(withHandoff)).destination).toMatchObject({
        kind: "sent",
        threadId: main,
      });
      yield* release();
      yield* selection({ action: "set", relayOrigin, threadId: null }, "person");
      expect(yield* readScratchWorkspaceId(main)).toBe("company");
      expect((yield* selection({ action: "get", relayOrigin })).main).toBeNull();
      expect((yield* take(ref)).outcome).toBe("taken");
      expect(launches).toEqual([]);
      yield* release();
      // No orchestrator: Send is refused before the claim, so nothing is written and no thread is made.
      const writes = tracker.writes.length;
      expect(yield* Effect.flip(take(withHandoff))).toMatchObject({
        reason: "no_orchestrator",
        detail: "No orchestrator to send it to.",
      });
      expect(tracker.writes).toHaveLength(writes);
      expect(launches).toEqual([]);
      expect(messages.map((m) => m.threadId)).toEqual([second, main]);
      expect(messages.map((m) => m.mode)).toEqual(["queue", "queue"]);
      expect(messages[0]?.text).toContain("banneret_start_task");
      expect(messages[1]?.text).toContain("banneret_route_task");
      expect(messages[1]?.text).toContain("Next: review");
    }).pipe(
      Effect.provide(
        LeaseService.layerWith({ readBackDelay: 0 }).pipe(
          Layer.provideMerge(infra),
          Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "take-routing-" })),
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    );
  },
);

const provider = (
  instanceId: string,
  models: ReadonlyArray<string>,
  patch: Partial<ServerProvider> = {},
) =>
  ({
    instanceId: ProviderInstanceId.make(instanceId),
    driver: instanceId,
    enabled: true,
    installed: true,
    status: "ready",
    auth: { status: "authenticated" },
    models: models.map((slug, index) => ({
      slug,
      name: slug,
      isCustom: false,
      isDefault: index === 0,
    })),
    ...patch,
  }) as ServerProvider;
const model = (instanceId: string, slug: string): ModelSelection => ({
  instanceId: ProviderInstanceId.make(instanceId),
  model: slug,
});

/** One joined company with a repository project, and whatever the case says the machine has. */
function modelWorld(options: {
  readonly settings?: Partial<ServerSettings>;
  readonly providers: ReadonlyArray<ServerProvider>;
}) {
  const repo = ProjectId.make("repo");
  const scratch = ProjectId.make("scratch");
  const parent = ThreadId.make("parent");
  const replacement = ThreadId.make("replacement");
  const created = ThreadId.make("created");
  const sent: { readonly threadId: ThreadId; readonly createdBy: string }[] = [];
  const launched: Array<{ projectId: ProjectId; modelSelection: ModelSelection }> = [];
  const { relayOrigin } = ref;
  const project = { id: repo, workspaceRoot: "/repo" } as OrchestrationProjectShell;
  const layer = Layer.mergeAll(
    enrolledAs(ME),
    Layer.mock(OrchestratorV2)({
      getThreadRecords: (id) => Effect.succeed({ thread: liveThreadShell(id) } as never),
    }),
    Layer.mock(ServerEnvironment)({
      getEnvironmentId: Effect.succeed(EnvironmentId.make("local")),
    }),
    Layer.mock(ProjectService)({
      listShells: () => Effect.succeed([project]),
      getShell: (id) => Effect.succeed(id === repo ? Option.some(project) : Option.none()),
    }),
    Layer.mock(ManagedProjectFolders)({
      namedProjectsRoot: "/projects",
      ensureScratchProject: Effect.succeed({ projectId: scratch }),
      isScratchProject: (id) => Effect.succeed(id === scratch),
    }),
    Layer.mock(ScheduledTaskService)({}),
    Layer.mock(ProviderRegistry)({ getProviders: Effect.succeed(options.providers) }),
    Layer.mock(ServerSettingsService)({
      getSettings: Effect.succeed({ ...DEFAULT_SERVER_SETTINGS, ...options.settings }),
    }),
    Layer.mock(ThreadLaunchService)({
      launch: (input) =>
        Effect.sync(() => {
          launched.push({ projectId: input.projectId, modelSelection: input.modelSelection });
          return { threadId: created } as ThreadLaunchResult;
        }),
    }),
    Layer.mock(ThreadManagementService)({
      getThreadShell: (id) =>
        Effect.succeed({
          ...liveThreadShell(id),
          projectId: id === parent || id === replacement ? repo : scratch,
        }),
      sendToThread: ({ threadId, createdBy }) =>
        Effect.sync(() => {
          sent.push({ threadId, createdBy });
          return {} as ThreadManagementSendResult;
        }),
    }),
  );
  const company = Workspaces.put({
    workspaces: [
      {
        id: "company",
        name: "Company",
        kind: "enterprise",
        updatedAt: "2026-11-20T00:00:00Z",
        projectKeys: ["path:local:/repo"],
        relay: { origin: relayOrigin, displayName: "Company" },
      },
    ],
  });
  const services = layer.pipe(
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "new-model-" })),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
  const run = <A, E>(effect: Effect.Effect<A, E, Layer.Success<typeof services>>) =>
    company.pipe(Effect.andThen(effect), Effect.provide(services));
  return { run, launched, sent, relayOrigin, repo, scratch, parent, replacement };
}

it.effect("lets an agent designate a project orchestrator in its own unmanaged workspace", () => {
  const { run, parent, repo } = modelWorld({ providers: [] });
  return run(
    Effect.gen(function* () {
      const designate = orchestratorHandler(parent, { action: "set", projectId: repo });
      expect(
        yield* Effect.flip(
          designate.pipe(
            Effect.provideService(WorkspacePolicySource, ({ workspaceId }) =>
              workspaceId === "company" ? { approvals: everyToolAsks } : undefined,
            ),
          ),
        ),
      ).toMatchObject({ message: expect.stringContaining("Raise an offer") });
      expect(yield* designate).toMatchObject({ projects: { [repo]: parent } });
    }),
  );
});

it.effect("changing Main keeps the role of a project that has no owner for now", () => {
  const { run, parent, repo, relayOrigin } = modelWorld({ providers: [] });
  return run(
    Effect.gen(function* () {
      yield* orchestratorHandler(parent, { action: "set", projectId: repo });
      yield* Workspaces.put({
        workspaces: [
          {
            id: "solo",
            name: "Mine",
            kind: "solo",
            updatedAt: "2026-11-21T00:00:00Z",
            projectKeys: ["path:local:/repo"],
          },
        ],
      });
      expect(
        (yield* selection({ action: "choose", relayOrigin, choice: "deferred" })).projects,
      ).toEqual({});
      expect((yield* readDesignations).company?.projects).toEqual({ [repo]: parent });
    }),
  );
});

it.effect("only checks past link confirmation for a move into a managed policy target", () => {
  const { run, parent } = modelWorld({ providers: [] });
  const shell = {
    ...liveThreadShell(parent),
    linkOrigin: { sessionId: "incoming", label: "Linked machine" },
  };
  return run(
    Effect.gen(function* () {
      const canMove = isForeignOrganizationTarget(parent).pipe(
        Effect.provideService(
          OrchestratorV2,
          OrchestratorV2.of({
            getThreadRecords: () => Effect.succeed({ thread: shell } as never),
          } as never),
        ),
      );
      expect(yield* canMove).toBe(false);
      expect(
        yield* canMove.pipe(
          Effect.provideService(WorkspacePolicySource, ({ threadId }) =>
            threadId === parent ? { deviceConfirmation: true } : undefined,
          ),
        ),
      ).toBe(true);
    }),
  );
});

const twoProviders = [
  provider("codex", ["codex-default", "codex-other"]),
  provider("claudeAgent", ["claude-default"]),
];
it.effect("only a verified person can set, clear or create Main over RPC", () => {
  const defaultModelSelection = model("codex", "codex-default");
  const world = modelWorld({ providers: twoProviders, settings: { defaultModelSelection } });
  const relayOrigin = world.relayOrigin;
  const personSession = AuthSessionId.make("desktop");
  const agentSession = AuthSessionId.make("unconfirmed-pairing");
  const asCaller = (sessionId: AuthSessionId, config: ServerConfig.ServerConfig["Service"]) => {
    const session = { sessionId, scopes: [AuthOrchestrationOperateScope] };
    const auth = {
      listClientSessions: (current: AuthSessionId) =>
        Effect.succeed([
          {
            sessionId: personSession,
            current: current === personSession,
            subject: "desktop-bootstrap",
            client: { deviceType: "desktop" },
          },
          {
            sessionId: agentSession,
            current: current === agentSession,
            subject: "one-time-token",
            client: { deviceType: "desktop" },
          },
        ] as never),
    };
    return LeaseService.sessionHandlers(
      session as never,
      auth as never,
      isVerifiedPersonSession(session, auth).pipe(
        Effect.provideService(ServerConfig.ServerConfig, config),
      ),
    )[TASK_LEASE_WS_METHODS.orchestrator];
  };
  return world
    .run(
      Effect.gen(function* () {
        const config = yield* ServerConfig.ServerConfig;
        const person = asCaller(personSession, config);
        const unconfirmed = asCaller(agentSession, config);
        const set = { action: "set", relayOrigin, threadId: world.parent } as const;
        const clear = { action: "set", relayOrigin, threadId: null } as const;
        const get = { action: "get", relayOrigin } as const;
        const refusal = {
          detail: "Only a confirmed device of the person can change the main orchestrator.",
        };

        expect(yield* Effect.flip(selectOrchestrator(set))).toMatchObject(refusal);
        expect(yield* Effect.flip(unconfirmed(set))).toMatchObject(refusal);
        expect(yield* Effect.flip(unconfirmed({ action: "create", relayOrigin }))).toMatchObject(
          refusal,
        );
        expect(yield* person(get)).toMatchObject({ main: null });
        expect(yield* person(set)).toMatchObject({ main: world.parent });
        expect(yield* Effect.flip(unconfirmed(clear))).toMatchObject(refusal);
        expect(yield* unconfirmed(get)).toMatchObject({ main: world.parent });
        expect(yield* Effect.flip(unconfirmed({ ...set, projectId: world.repo }))).toMatchObject({
          detail: expect.stringContaining("approve"),
        });
        expect(yield* person({ ...set, projectId: world.repo })).toMatchObject({
          projects: { repo: world.parent },
        });
        const replaceProject = {
          ...set,
          projectId: world.repo,
          threadId: world.replacement,
        } as const;
        expect(
          yield* Effect.flip(unconfirmed({ ...replaceProject, replace: "settle" })),
        ).toMatchObject({
          detail: expect.stringContaining("approve"),
        });
        expect(yield* unconfirmed(get)).toMatchObject({
          main: world.parent,
          projects: { [world.repo]: world.parent },
        });
        expect(
          yield* Effect.flip(unconfirmed({ ...replaceProject, replace: "keep" })),
        ).toMatchObject({
          detail: expect.stringContaining("approve"),
        });
        expect(yield* person({ ...replaceProject, replace: "keep" })).toMatchObject({
          projects: { repo: world.replacement },
        });
        expect(yield* person(clear)).toMatchObject({ main: null });
        expect(world.launched).toEqual([]);
        expect(yield* person({ action: "create", relayOrigin })).toMatchObject({
          main: ThreadId.make("created"),
        });
        expect(world.launched).toEqual([
          { projectId: world.scratch, modelSelection: defaultModelSelection },
        ]);
      }),
    )
    .pipe(
      Effect.provideService(WorkspacePolicySource, ({ workspaceId }) =>
        workspaceId === "company"
          ? { approvals: everyToolAsks, deviceConfirmation: true }
          : undefined,
      ),
    );
});

const exhausted = {
  usageLimits: { windows: [{ id: "primary", label: "Weekly", usedPercent: 100 }] },
} as unknown as Partial<ServerProvider>;

const claudeDefault = model("claudeAgent", "claude-default");
const codexExhausted = [
  provider("codex", ["codex-default"], exhausted),
  provider("claudeAgent", ["claude-default"]),
];

it.effect.each<{
  readonly name: string;
  readonly settings: Partial<ServerSettings>;
  readonly providers: ReadonlyArray<ServerProvider>;
}>([
  {
    name: "uses the one signed-in provider's default when nothing is saved",
    settings: {},
    providers: [
      provider("codex", ["codex-default"], { status: "error" }),
      provider("claudeAgent", ["claude-default"]),
    ],
  },
  {
    name: "uses the saved default",
    settings: { defaultModelSelection: claudeDefault },
    providers: twoProviders,
  },
  {
    name: "uses the fallback when the saved default's usage window is used up",
    settings: {
      defaultModelSelection: model("codex", "codex-default"),
      fallbackModelSelection: claudeDefault,
    },
    providers: codexExhausted,
  },
  {
    name: "moves to the usable provider when the saved default's is signed out",
    settings: { defaultModelSelection: model("codex", "codex-default") },
    providers: [
      provider("codex", ["codex-default"], {
        status: "warning",
        auth: { status: "unauthenticated" },
      }),
      provider("claudeAgent", ["claude-default"]),
    ],
  },
  {
    name: "keeps the saved default when the usage fallback's provider is signed out",
    settings: {
      defaultModelSelection: claudeDefault,
      fallbackModelSelection: model("codex", "codex-default"),
    },
    providers: [
      provider("claudeAgent", ["claude-default"], exhausted),
      provider("codex", ["codex-default"], {
        status: "error",
        auth: { status: "unauthenticated" },
      }),
    ],
  },
  {
    name: "applies the fallback to the automatic pick too",
    settings: { fallbackModelSelection: claudeDefault },
    providers: codexExhausted,
  },
])("a new main orchestrator $name", ({ settings, providers }) => {
  const world = modelWorld({ settings, providers });
  return world.run(
    Effect.gen(function* () {
      yield* selection({ action: "create", relayOrigin: world.relayOrigin });
      expect(world.launched).toEqual([{ projectId: world.scratch, modelSelection: claudeDefault }]);
    }),
  );
});

it.effect.each<{ readonly name: string; readonly settings: Partial<ServerSettings> }>([
  { name: "nothing is saved", settings: {} },
  {
    name: "a default and a fallback are saved",
    settings: {
      defaultModelSelection: model("codex", "codex-default"),
      fallbackModelSelection: model("codex", "codex-default"),
    },
  },
])("says no_model when no provider can be used and $name", ({ settings }) => {
  const world = modelWorld({
    settings,
    providers: [provider("codex", ["codex-default"], { status: "error" })],
  });
  return world.run(
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        selection({ action: "create", relayOrigin: world.relayOrigin }),
      );
      expect(error).toMatchObject({
        reason: "no_model",
        message: "No model is available on this machine.",
      });
      expect(world.launched).toEqual([]);
      expect((yield* selection({ action: "get", relayOrigin: world.relayOrigin })).main).toBeNull();
    }),
  );
});

it.effect("a new-thread hand-off into a project uses that project's model", () => {
  const world = modelWorld({
    settings: {
      defaultModelSelection: model("codex", "codex-default"),
      projectSettingsFolded: true,
      projectSettingsOverrides: {
        [ProjectId.make("repo")]: {
          defaultModelSelection: model("claudeAgent", "claude-default"),
        },
      },
    },
    providers: twoProviders,
  });
  return world.run(
    Effect.gen(function* () {
      yield* selection({
        action: "set",
        relayOrigin: world.relayOrigin,
        threadId: world.parent,
      });
      yield* sendTask(
        { ...ref, handoffTaskId: "task-7" },
        {
          url: "https://github.com/example/app/issues/7",
          title: "Guild invites",
          note: null,
          claim: "claim",
          newThread: true,
        },
      );
      expect(world.launched).toEqual([
        { projectId: world.repo, modelSelection: model("claudeAgent", "claude-default") },
      ]);
    }),
  );
});

it.effect("sandbox and task delivery preserve the verified caller's provenance at main", () => {
  const world = modelWorld({ providers: twoProviders });
  return world.run(
    Effect.gen(function* () {
      yield* selection({ action: "set", relayOrigin: world.relayOrigin, threadId: world.parent });
      const task = {
        title: "Work",
        url: "https://github.com/example/project/issues/1",
        note: null,
      };
      yield* sendTask(ref, { ...task, claim: "sandbox" }, true);
      yield* sendTask(ref, { ...task, claim: "task" }).pipe(
        Effect.provideService(VerifiedInputAuthor, "user"),
      );
      expect(world.sent).toEqual([
        { threadId: world.parent, createdBy: "agent" },
        { threadId: world.parent, createdBy: "user" },
      ]);
    }),
  );
});

it.effect("stops automatic routing before reading or starting an orchestrator", () => {
  const world = modelWorld({ providers: [] });
  return world.run(
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        sendTask(ref, {
          title: "Work",
          url: "https://github.com/example/project/issues/1",
          note: null,
          claim: "test",
        }),
      );
      expect(error).toMatchObject({ reason: "no_orchestrator" });
      expect(world.launched).toEqual([]);
    }).pipe(
      Effect.provideService(Features, {
        ...Features.defaultValue(),
        enabled: () => Effect.succeed(false),
      }),
    ),
  );
});
