// First-time setup of the main orchestrator: the states a person's answer moves between, kept in
// `orchestrators.json`. Each case names the row of the state table it covers
// (docs/hub/map/orchestrators.md, "Setting up the main orchestrator"). A "restart" builds a new layer
// over the same folder: the server holds nothing in memory.
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import {
  AuthAccessWriteScope,
  AuthSessionId,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  EventId,
  OrchestratorDesignations,
  ProjectId,
  ProviderInstanceId,
  TASK_LEASE_WS_METHODS,
  ThreadId,
  type ModelSelection,
  type OrchestrationV2ServerCommand,
  type ServerProvider,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { EnvironmentAuth, type AuthenticatedSession } from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import { OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
import {
  ThreadLaunchService,
  type ThreadLaunchResult,
} from "../orchestration-v2/ThreadLaunchService.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import { ScheduledTaskService } from "../scheduledTasks/ScheduledTaskService.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { selection as selectOrchestrator, subscribeDesignations } from "./Orchestrator.ts";
import { ConfirmedMainChange, readDesignations, saveDesignations } from "./OrchestratorState.ts";
import { makeScratchCreation } from "./scratchCreation.ts";
import { recordScratchOwner } from "./ScratchOwnership.ts";
import { orchestratorHandler } from "./agents/threadHandlers.ts";
import { levelFor, toolkitSource } from "./plugins/levels.ts";
import * as Workspaces from "./Workspaces.ts";
import { sessionHandlers } from "./lease/LeaseService.ts";
import { isVerifiedPersonSession } from "./personSession.ts";
import { WorkspacePolicySource } from "./workspacePolicy.ts";
import { enrolledAs, ME, ref } from "./lease/leaseTracker.testkit.ts";

const selection: typeof selectOrchestrator = (input, asker, session, expectedHolder) =>
  selectOrchestrator(input, asker ?? "person", session, expectedHolder);

const { relayOrigin } = ref;
const scratch = ProjectId.make("scratch");
const mine = ThreadId.make("mine");
const companyThread = ThreadId.make("company-mine");
const created = ThreadId.make("created");
const codex: ModelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "codex-default",
};
const provider = (instanceId: string, status: "ready" | "error" = "ready") =>
  ({
    instanceId: ProviderInstanceId.make(instanceId),
    driver: instanceId,
    enabled: true,
    installed: true,
    status,
    auth: { status: "authenticated" },
    models: [
      {
        slug: `${instanceId.replace("Agent", "")}-default`,
        name: "d",
        isCustom: false,
        isDefault: true,
      },
    ],
  }) as unknown as ServerProvider;

/** A machine with one folder of state, a company, and whatever threads and providers the case sets. */
function world(options: { readonly providers?: ReadonlyArray<ServerProvider> } = {}) {
  const launched: Array<{
    projectId: ProjectId;
    title: string;
    modelSelection: ModelSelection;
    createdBy: string;
  }> = [];
  const commands: OrchestrationV2ServerCommand[] = [];
  const gone = new Map<ThreadId, "archivedAt" | "settledAt" | "deletedAt">();
  const providers = options.providers ?? [provider("claudeAgent")];
  const layer = (baseDir: string) =>
    Layer.mergeAll(
      enrolledAs(ME),
      Layer.mock(ServerEnvironment)({
        getEnvironmentId: Effect.succeed(EnvironmentId.make("local")),
      }),
      Layer.mock(ProjectService)({
        listShells: () => Effect.succeed([]),
        getShell: () => Effect.succeedNone,
      }),
      Layer.mock(ManagedProjectFolders)({
        namedProjectsRoot: "/projects",
        ensureScratchProject: Effect.succeed({ projectId: scratch }),
        isScratchProject: (id) => Effect.succeed(id === scratch),
      }),
      Layer.mock(ScheduledTaskService)({}),
      Layer.mock(ProviderRegistry)({ getProviders: Effect.succeed(providers) }),
      Layer.mock(ServerSettingsService)({ getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS) }),
      Layer.mock(ThreadLaunchService)({
        launch: (input) =>
          Effect.gen(function* () {
            const shell = liveThreadShell(created);
            const beforeCreation = yield* makeScratchCreation;
            yield* beforeCreation([
              {
                id: EventId.make("event:created"),
                threadId: created,
                providerInstanceId: shell.providerInstanceId,
                occurredAt: shell.createdAt,
                type: "thread.created",
                payload: {
                  ...shell,
                  projectId: input.projectId,
                  snoozedUntil: null,
                  snoozedAt: null,
                  lastVisitedAt: null,
                },
              },
            ]).pipe(Effect.orDie);
            launched.push({
              projectId: input.projectId,
              title: input.title ?? "",
              modelSelection: input.modelSelection,
              createdBy: input.createdBy ?? "user",
            });
            return { threadId: created } as ThreadLaunchResult;
          }),
      }),
      Layer.mock(OrchestratorV2)({
        getThreadRecords: () => Effect.succeed({ thread: {} } as never),
      }),
      Layer.mock(ThreadManagementService)({
        getThreadShell: (id) => {
          const unavailable = gone.get(id);
          return Effect.succeed({
            ...liveThreadShell(id),
            projectId: scratch,
            ...(unavailable ? { [unavailable]: "2026-12-01" as never } : {}),
          });
        },
        dispatch: (command) =>
          Effect.sync(() => {
            commands.push(command);
            return {} as never;
          }),
      }),
    ).pipe(
      Layer.provideMerge(ServerConfig.layerTest(process.cwd(), baseDir)),
      Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    );
  const run = <A, E>(
    effect: Effect.Effect<A, E, Layer.Success<ReturnType<typeof layer>>>,
    baseDir: string,
  ) =>
    Workspaces.put({
      workspaces: [
        {
          id: "company",
          name: "Guild",
          kind: "enterprise",
          updatedAt: "2026-11-20T00:00:00Z",
          projectKeys: [],
          relay: { origin: relayOrigin, displayName: "Guild" },
        },
      ],
    }).pipe(
      Effect.andThen(recordScratchOwner(companyThread, "company")),
      Effect.andThen(effect),
      Effect.provide(layer(baseDir)),
    );
  const folder = Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    return yield* fs.makeTempDirectory({ prefix: "orch-setup-" });
  }).pipe(Effect.provide(NodeServices.layer));
  return { launched, commands, gone, run, folder };
}

const company = { relayOrigin } as const;
const get = (scope: { relayOrigin?: string }) => selection({ ...scope, action: "get" });
const choose = (scope: { relayOrigin?: string }, choice: "deferred" | "declined") =>
  selection({ ...scope, action: "choose", choice });
const empty = { main: null, projects: {} };

it.effect("Unasked: opening the card reads the slot and changes nothing", () => {
  const w = world();
  return Effect.gen(function* () {
    const dir = yield* w.folder;
    yield* w.run(
      Effect.gen(function* () {
        expect(yield* get(company)).toEqual(empty);
        expect(yield* get(company)).toEqual(empty);
        expect(yield* get({})).toEqual(empty);
        expect(w.launched).toEqual([]);
      }),
      dir,
    );
  });
});

it.effect("Unasked: Create makes one thread with the chosen model and level, and sets it", () => {
  const w = world({ providers: [provider("claudeAgent"), provider("codex")] });
  return Effect.gen(function* () {
    const dir = yield* w.folder;
    yield* w.run(
      Effect.gen(function* () {
        const made = yield* selection({
          ...company,
          action: "create",
          model: codex,
          toolLevel: "read",
        });
        expect(made).toEqual({ main: created, projects: {} });
        expect(w.launched).toEqual([
          {
            projectId: scratch,
            title: "Company orchestrator",
            modelSelection: codex,
            createdBy: "user",
          },
        ]);
        expect(yield* levelFor(created, toolkitSource)).toBe("read");
      }),
      dir,
    );
  });
});

it.effect("Create runs once: a second Create from another window is refused", () => {
  const w = world();
  return Effect.gen(function* () {
    const dir = yield* w.folder;
    yield* w.run(
      Effect.gen(function* () {
        const results = yield* Effect.all(
          [
            Effect.result(selection({ ...company, action: "create" })),
            Effect.result(selection({ ...company, action: "create" })),
          ],
          { concurrency: 2 },
        );
        const made = results.filter((result) => result._tag === "Success");
        const refused = results.filter((result) => result._tag === "Failure");
        expect(made).toHaveLength(1);
        expect(refused).toHaveLength(1);
        expect(refused[0]).toMatchObject({
          failure: { detail: "You already have a main orchestrator for Guild." },
        });
        expect(w.launched).toHaveLength(1);
        expect((yield* get(company)).main).toBe(created);
      }),
      dir,
    );
  });
});

it.effect("Create is refused while the slot holds a thread someone else designated", () => {
  const w = world();
  return Effect.gen(function* () {
    const dir = yield* w.folder;
    yield* w.run(
      Effect.gen(function* () {
        yield* selection({ ...company, action: "set", threadId: companyThread });
        const error = yield* Effect.flip(selection({ ...company, action: "create" }));
        expect(error).toMatchObject({ reason: "unavailable" });
        expect(w.launched).toEqual([]);
        expect((yield* get(company)).main).toBe(companyThread);
      }),
      dir,
    );
  });
});

it.effect("Only the verified person path creates a main orchestrator", () => {
  const w = world();
  return Effect.gen(function* () {
    const dir = yield* w.folder;
    yield* w.run(
      Effect.gen(function* () {
        expect(yield* Effect.flip(orchestratorHandler(mine, { action: "create" }))).toMatchObject({
          message: "Ask your person to make this main orchestrator change.",
        });
        expect(w.launched).toEqual([]);
        expect((yield* selection({ action: "create" }, "person")).main).toBe(created);
        expect(w.launched.map((l) => l.createdBy)).toEqual(["user"]);
      }),
      dir,
    );
  });
});

it.effect("An agent cannot create or set a main orchestrator after the person declined", () => {
  const w = world();
  return Effect.gen(function* () {
    const dir = yield* w.folder;
    yield* w.run(
      Effect.gen(function* () {
        yield* choose({}, "declined");
        const create = yield* Effect.flip(orchestratorHandler(mine, { action: "create" }));
        const set = yield* Effect.flip(orchestratorHandler(mine, { action: "set" }));
        for (const error of [create, set])
          expect(error.message).toBe(
            "They said they don't want one; they can set one up from the Set up orchestrator row.",
          );
        expect(w.launched).toEqual([]);
        expect(yield* get({})).toEqual({ ...empty, choice: "declined" });
        // Their own row still sets one up, and a deferred answer does not stop an agent.
        yield* selection({ action: "create" });
        expect((yield* get({})).choice).toBeUndefined();
      }),
      dir,
    );
  });
});

it.effect("A deferred answer allows an approved main designation", () => {
  const w = world();
  return Effect.gen(function* () {
    const dir = yield* w.folder;
    yield* w.run(
      Effect.gen(function* () {
        yield* choose({}, "deferred");
        const request = orchestratorHandler(mine, { action: "set" });
        expect(yield* Effect.flip(request)).toMatchObject({
          message: "Ask your person to make this main orchestrator change.",
        });
        expect(
          yield* request.pipe(Effect.provideService(ConfirmedMainChange, "set")),
        ).toMatchObject({
          main: mine,
        });
      }),
      dir,
    );
  });
});

it.effect(
  "a paired person's main request requires device confirmation only in the managed workspace",
  () => {
    const w = world();
    return Effect.gen(function* () {
      const dir = yield* w.folder;
      yield* w.run(
        Effect.gen(function* () {
          const session: AuthenticatedSession = {
            sessionId: AuthSessionId.make("paired"),
            scopes: [AuthAccessWriteScope],
            subject: "one-time-token",
            method: "browser-session-cookie",
          };
          const issuedAt = yield* DateTime.now;
          const auth = yield* EnvironmentAuth.pipe(
            Effect.provide(
              Layer.mock(EnvironmentAuth)({
                listClientSessions: () =>
                  Effect.succeed([
                    {
                      ...session,
                      issuedAt,
                      expiresAt: DateTime.add(issuedAt, { hours: 1 }),
                      lastConnectedAt: null,
                      connected: true,
                      current: true,
                      client: { deviceType: "desktop" },
                    },
                  ]),
              }),
            ),
          );
          const context =
            yield* Effect.context<Effect.Services<ReturnType<typeof isVerifiedPersonSession>>>();
          const person = isVerifiedPersonSession(session, auth).pipe(
            Effect.provideContext(context),
          );
          const request = sessionHandlers(session, auth, person)[
            TASK_LEASE_WS_METHODS.orchestrator
          ];
          const managed = Effect.provideService(WorkspacePolicySource, ({ workspaceId }) =>
            workspaceId === "company" ? { deviceConfirmation: true } : undefined,
          );
          const set = { ...company, action: "set", threadId: companyThread } as const;

          expect(yield* Effect.flip(request(set).pipe(managed))).toMatchObject({
            detail: "Only a confirmed device of the person can change the main orchestrator.",
          });
          expect(yield* get(company)).toEqual(empty);
          expect(yield* request({ action: "set", threadId: mine }).pipe(managed)).toMatchObject({
            main: mine,
          });
          expect(yield* request(set)).toMatchObject({ main: companyThread });
        }),
        dir,
      );
    });
  },
);

it.effect("Default can create a main orchestrator too", () => {
  const w = world();
  return Effect.gen(function* () {
    const dir = yield* w.folder;
    yield* w.run(
      Effect.gen(function* () {
        expect((yield* selection({ action: "create" })).main).toBe(created);
        expect(w.launched.map((l) => l.title)).toEqual(["Default orchestrator"]);
        expect((yield* get(company)).main).toBeNull();
      }),
      dir,
    );
  });
});

it.effect("Unasked: Use existing designates the thread and makes no new one", () => {
  const w = world();
  return Effect.gen(function* () {
    const dir = yield* w.folder;
    yield* w.run(
      Effect.gen(function* () {
        expect(yield* selection({ ...company, action: "set", threadId: companyThread })).toEqual({
          main: companyThread,
          projects: {},
        });
        expect(w.launched).toEqual([]);
      }),
      dir,
    );
  });
});

it.effect("Not now and I don't want one are recorded, and survive a restart", () => {
  const w = world();
  return Effect.gen(function* () {
    const dir = yield* w.folder;
    yield* w.run(choose(company, "deferred"), dir);
    expect(yield* w.run(get(company), dir)).toEqual({ ...empty, choice: "deferred" });
    yield* w.run(choose(company, "declined"), dir);
    // A restart is a new layer over the same folder.
    expect(yield* w.run(get(company), dir)).toEqual({ ...empty, choice: "declined" });
    expect(yield* w.run(get({}), dir)).toEqual(empty);
    expect(w.launched).toEqual([]);
  });
});

it.effect("Deferred or Declined: Create and Use existing set up and clear the choice", () => {
  const w = world();
  return Effect.gen(function* () {
    const dir = yield* w.folder;
    yield* w.run(choose(company, "declined"), dir);
    expect((yield* w.run(selection({ ...company, action: "create" }), dir)).choice).toBeUndefined();
    expect(yield* w.run(get(company), dir)).toEqual({ main: created, projects: {} });
    // The other row: Deferred, then Use existing.
    yield* w.run(selection({ ...company, action: "set", threadId: null }), dir);
    yield* w.run(choose(company, "deferred"), dir);
    expect(
      yield* w.run(selection({ ...company, action: "set", threadId: companyThread }), dir),
    ).toEqual({
      main: companyThread,
      projects: {},
    });
  });
});

it.effect.each(["archivedAt", "settledAt", "deletedAt"] as const)(
  "a holder with %s keeps its roles until the person clears them",
  (unavailable) => {
    const w = world();
    return Effect.gen(function* () {
      const dir = yield* w.folder;
      yield* w.run(
        Effect.gen(function* () {
          yield* selection({ ...company, action: "set", threadId: companyThread });
          expect(yield* selection({ ...company, action: "set", threadId: null })).toEqual({
            ...empty,
            choice: "deferred",
          });
          yield* selection({ ...company, action: "set", threadId: companyThread });
          yield* saveDesignations("company", {
            main: companyThread,
            projects: { scratch: companyThread },
          });
          w.gone.set(companyThread, unavailable);
          expect(yield* get(company)).toEqual({
            ...empty,
            mainOffline: true,
            choice: "deferred",
            ...(unavailable === "archivedAt" ? { mainArchivedLocally: true } : {}),
          });
          expect(yield* readDesignations).toMatchObject({
            company: { main: companyThread, projects: { scratch: companyThread } },
          });
          expect(yield* selection({ ...company, action: "set", threadId: null })).toEqual({
            ...empty,
            choice: "deferred",
          });
          expect(yield* readDesignations).toMatchObject({ company: { main: null } });
        }),
        dir,
      );
    });
  },
);

it.effect("sets mainArchivedLocally only when archive is the sole reason a main is offline", () => {
  const w = world();
  return Effect.gen(function* () {
    const dir = yield* w.folder;
    yield* w.run(
      Effect.gen(function* () {
        yield* selection({ ...company, action: "set", threadId: companyThread });
        yield* saveDesignations("company", { main: companyThread, projects: {} });

        // archived only → mainArchivedLocally set
        w.gone.set(companyThread, "archivedAt");
        const archived = yield* get(company);
        expect(archived).toMatchObject({ mainOffline: true });
        expect(archived.mainArchivedLocally).toBe(true);

        w.gone.delete(companyThread);
        expect((yield* get(company)).main).toBe(companyThread);
        // settled only → no mainArchivedLocally
        w.gone.set(companyThread, "settledAt");
        const settled = yield* get(company);
        expect(settled).toMatchObject({ mainOffline: true });
        expect(settled.mainArchivedLocally).toBeUndefined();

        // deleted only → no mainArchivedLocally
        w.gone.set(companyThread, "deletedAt");
        const deleted = yield* get(company);
        expect(deleted).toMatchObject({ mainOffline: true });
        expect(deleted.mainArchivedLocally).toBeUndefined();

        // after a mutation that clears main: flag absent
        w.gone.set(companyThread, "archivedAt");
        const after = yield* selection({ ...company, action: "set", threadId: null });
        expect(after.mainArchivedLocally).toBeUndefined();
      }),
      dir,
    );
  });
});

it.effect("A choice does not touch project orchestrators, and a main is never asked about", () => {
  const w = world();
  return Effect.gen(function* () {
    const dir = yield* w.folder;
    yield* w.run(
      Effect.gen(function* () {
        yield* choose(company, "declined");
        expect(yield* get(company)).toEqual({ ...empty, choice: "declined" });
        yield* selection({ ...company, action: "set", threadId: companyThread });
        const refused = yield* Effect.flip(choose(company, "deferred"));
        expect(refused.message).toBe("You already have a main orchestrator for Guild.");
        expect((yield* get(company)).main).toBe(companyThread);
      }),
      dir,
    );
  });
});

it.effect("pushes a retirement refresh despite saves to other workspaces and on reconnect", () => {
  const w = world();
  return Effect.gen(function* () {
    const dir = yield* w.folder;
    yield* w.run(
      Effect.scoped(
        Effect.gen(function* () {
          yield* selection({ ...company, action: "set", threadId: companyThread });
          const pull = yield* Stream.toPull(subscribeDesignations(relayOrigin));
          const [initial] = yield* pull;
          yield* selection({ ...company, action: "set", threadId: null });
          for (let index = 0; index < 65; index++) {
            yield* saveDesignations(`other-${index}`, empty);
          }
          const next = yield* pull.pipe(
            Effect.timeoutOption("1 second"),
            Effect.forkScoped({ startImmediately: true }),
          );
          yield* TestClock.adjust("1 second");
          const [retired] = Option.getOrThrow(yield* Fiber.join(next));
          expect(retired).toBeGreaterThan(initial);
          expect(yield* get(company)).toEqual({ ...empty, choice: "deferred" });

          const reconnected = yield* Stream.runHead(subscribeDesignations(relayOrigin));
          expect(Option.getOrThrow(reconnected)).toBeGreaterThan(retired);
        }),
      ),
      dir,
    );
  });
});

it.effect("No model: Create launches nothing and the slot stays Unasked", () => {
  const w = world({ providers: [provider("codex", "error")] });
  return Effect.gen(function* () {
    const dir = yield* w.folder;
    yield* w.run(
      Effect.gen(function* () {
        const error = yield* Effect.flip(selection({ ...company, action: "create" }));
        expect(error).toMatchObject({ reason: "no_model" });
        expect(w.launched).toEqual([]);
        expect(yield* get(company)).toEqual(empty);
      }),
      dir,
    );
  });
});

it.effect("Configure changes the model and tool level of the main thread", () => {
  const w = world();
  return Effect.gen(function* () {
    const dir = yield* w.folder;
    yield* w.run(
      Effect.gen(function* () {
        const none = yield* Effect.flip(
          selection({ ...company, action: "configure", model: codex }, "person"),
        );
        expect(none.message).toBe("Set up a main orchestrator for Guild first.");
        yield* selection({ ...company, action: "set", threadId: companyThread });
        yield* selection(
          { ...company, action: "configure", model: codex, toolLevel: "none" },
          "person",
        );
        expect(yield* levelFor(companyThread, toolkitSource)).toBe("none");
        expect(w.commands).toMatchObject([
          { type: "thread.model-selection.set", threadId: companyThread, modelSelection: codex },
        ]);
      }),
      dir,
    );
  });
});

it.effect("Configure refuses an agent or an unverified caller before changing settings", () => {
  const w = world();
  return Effect.gen(function* () {
    const dir = yield* w.folder;
    yield* w.run(
      Effect.gen(function* () {
        yield* selection({ ...company, action: "set", threadId: companyThread });
        const level = yield* levelFor(companyThread, toolkitSource);
        for (const caller of ["agent", undefined] as const) {
          for (const change of [{ model: codex }, { toolLevel: "none" as const }]) {
            const error = yield* Effect.flip(
              selectOrchestrator({ ...company, action: "configure", ...change }, caller),
            );
            expect(error).toMatchObject({ reason: "refused" });
          }
        }
        expect(w.commands).toEqual([]);
        expect(yield* levelFor(companyThread, toolkitSource)).toBe(level);
      }),
      dir,
    );
  });
});

// The previous release read `{ main, projects }` and ignored any other key: a file written now must
// still load there, and a file written there must read as Unasked here.
const previousRelease = Schema.fromJsonString(
  Schema.Record(
    Schema.String,
    Schema.Struct({
      main: Schema.NullOr(ThreadId),
      projects: Schema.Record(Schema.String, ThreadId),
    }),
  ),
);
const current = Schema.fromJsonString(Schema.Record(Schema.String, OrchestratorDesignations));

it("the file shape loads in both directions", () => {
  const written = JSON.stringify({ company: { main: null, projects: {}, choice: "declined" } });
  expect(Schema.decodeSync(previousRelease)(written)).toEqual({
    company: { main: null, projects: {} },
  });
  const old = JSON.stringify({ personal: { main: "mine", projects: { p: "t" } } });
  expect(Schema.decodeSync(current)(old)).toEqual({
    personal: { main: "mine", projects: { p: "t" } },
  });
});

it.effect("a file written by the previous release reads as Unasked after a restart", () => {
  const w = world();
  return Effect.gen(function* () {
    const dir = yield* w.folder;
    expect(
      yield* w.run(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const file = path.join(
            path.dirname(yield* Workspaces.workspacesFilePath),
            "orchestrators.json",
          );
          yield* fs.writeFileString(
            file,
            JSON.stringify({ company: { main: null, projects: {} } }),
          );
          return yield* get(company);
        }),
        dir,
      ),
    ).toEqual(empty);
  });
});
