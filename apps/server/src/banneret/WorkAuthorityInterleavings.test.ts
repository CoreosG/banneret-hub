import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  AuthSessionId,
  CommandId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type AuthClientSession,
  type OrchestrationV2Run,
  type ScheduledTaskUpsertInput,
} from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as SqlClient from "effect/sql/SqlClient";
import * as ServerConfig from "../config.ts";
import { CodexProviderCapabilitiesV2 } from "../orchestration-v2/Adapters/CodexAdapterV2.ts";
import * as Receipts from "../orchestration-v2/CommandReceiptStore.ts";
import * as Orchestration from "../orchestration-v2/Orchestrator.ts";
import * as Registry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import type { ProviderAdapterV2 } from "@t3tools/provider-core/server/ProviderAdapter";
import * as Replay from "../orchestration-v2/testkit/ProviderReplayHarness.ts";
import { ThreadLaunchService } from "../orchestration-v2/ThreadLaunchService.ts";
import * as Management from "../orchestration-v2/ThreadManagementService.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import * as Schedules from "../scheduledTasks/ScheduledTaskService.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as Settings from "../serverSettings.ts";
import { SecretRequests } from "../secrets/SecretRequests.ts";
import { VerifiedInputAuthor } from "./messageProvenance.ts";
import { currentWorkAuthority } from "./workAuthority.ts";
import { personStartedTurn } from "./plugins/threadSettings.ts";
import { webSocketProvenance } from "./webSocketThreadIntake.ts";

import { WorkspacePolicySource } from "./workspacePolicy.ts";
import { everyToolAsks } from "./safeguards.testkit.ts";

const withCompanyPolicy = Effect.provideService(WorkspacePolicySource, () => ({
  approvals: everyToolAsks,
  deviceConfirmation: true,
}));

const threadId = ThreadId.make("authority-interleavings");
const projectId = ProjectId.make("project");
const providerInstanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId: providerInstanceId, model: "test" };
const person = Effect.provideService(VerifiedInputAuthor, "user");
const adapter = {
  instanceId: providerInstanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("The dispatch tests do not start a provider"),
} as ProviderAdapterV2["Service"];
const database = Sqlite.layerMemory;
const orchestration = Replay.layerWithRegistry(
  { name: "work-authority-interleavings" },
  Registry.layerFromAdapters([adapter]),
  { databaseLayer: database, runEffectWorker: false },
);
const layer = Management.layer.pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      orchestration,
      Receipts.layer.pipe(Layer.provide(database)),
      Settings.layerTest(),
    ),
  ),
  Layer.provideMerge(database),
);

const world = Effect.fn(function* () {
  const threads = yield* Management.ThreadManagementService;
  const orchestrator = yield* Orchestration.OrchestratorV2;
  const sql = yield* SqlClient.SqlClient;
  yield* threads.dispatch({
    type: "thread.create",
    commandId: CommandId.make("create"),
    threadId,
    projectId,
    modelSelection,
    title: "Work",
    createdBy: "agent",
    creationSource: "server",
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
  });
  const latest = Effect.map(orchestrator.getThreadProjection(threadId), (projection) =>
    projection.runs.at(-1)!,
  );
  const dispatch = (mode?: { readonly type: "defer_start" }) =>
    threads
      .dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("work"),
        threadId,
        messageId: MessageId.make("work"),
        text: "Work",
        attachments: [],
        modelSelection,
        createdBy: "user",
        creationSource: "web",
        dispatchMode: mode ?? { type: "start_immediately" },
      })
      .pipe(Effect.andThen(latest));
  const scheduledTick = yield* Ref.make<Effect.Effect<void>>(Effect.void);
  const register: Scheduler.Scheduler["Service"]["register"] = <E, R>(
    name: string,
    due: Effect.Effect<void, E, R>,
  ) =>
    name === "scheduled-tasks"
      ? Effect.context<R>().pipe(
          Effect.flatMap((context) =>
            Ref.set(scheduledTick, due.pipe(Effect.provideContext(context), Effect.orDie)),
          ),
        )
      : Effect.void;
  const fixtures = Layer.mergeAll(
    ManagedPolicy.layerTest(),
    Layer.mock(ThreadLaunchService)({}),
    Layer.succeed(Management.ThreadManagementService, threads),
    Layer.mock(SecretRequests)({}),
    Layer.mock(ManagedProjectFolders)({
      namedProjectsRoot: "/projects",
      isScratchProject: () => Effect.succeed(false),
    }),
    NodeCrypto.layer,
    Layer.succeed(Scheduler.Scheduler, { register }),
  );
  const schedule = {
    title: "Timer",
    prompt: "Check progress",
    enabled: true,
    schedule: { type: "interval", everyMs: 60_000 },
    projectId,
    threadId,
    threadMode: "continue",
    workspaceStrategy: { type: "root" },
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
  } satisfies ScheduledTaskUpsertInput;
  const withScheduler = <A, E, R>(operation: Effect.Effect<A, E, R>) =>
    operation.pipe(Effect.provide(Schedules.layer.pipe(Layer.provide(fixtures))));
  const get = (run: OrchestrationV2Run) => currentWorkAuthority(threadId, run.id);
  const queued = latest.pipe(Effect.flatMap(get));
  const directMove = sql`UPDATE orchestration_v2_projection_threads
    SET payload_json = json_set(payload_json, '$.worktreePath', '/other-worktree')
    WHERE thread_id = ${threadId}`;
  return {
    dispatch,
    threads,
    get,
    queued,
    latest,
    schedule,
    withScheduler,
    directMove,
    scheduledTick,
  };
});

it.effect("a verified WebSocket send keeps its message marker and effective run authority", () =>
  Effect.gen(function* () {
    const { threads, latest } = yield* world();
    const sessionId = AuthSessionId.make("confirmed-desktop");
    const ws = webSocketProvenance(
      { sessionId },
      {
        listClientSessions: () =>
          Effect.succeed([
            {
              sessionId,
              current: true,
              subject: "desktop-bootstrap",
              client: { deviceType: "desktop" },
            },
          ] as AuthClientSession[]),
      },
      {
        dispatchCommand: (command) => threads.dispatch(command),
        launchThread: () => Effect.die("This test sends to an existing thread"),
      },
    );
    const messageId = MessageId.make("verified-send");
    yield* ws.dispatchCommand(
      {
        type: "message.dispatch",
        commandId: CommandId.make("verified-send"),
        threadId,
        messageId,
        text: "Work",
        attachments: [],
        modelSelection,
        createdBy: "agent",
        creationSource: "mobile",
        dispatchMode: { type: "start_immediately" },
      },
      { managesProviders: false },
    );
    const messages = yield* threads.getMessagesById(threadId, [messageId]);
    expect(messages.get(messageId)).toMatchObject({
      createdBy: "user",
      creationSource: "mobile",
      personVerified: true,
    });
    expect(yield* personStartedTurn(threads, threadId, (yield* latest).id)).toBe(true);
  }).pipe(
    Effect.provide(
      Layer.merge(
        layer,
        ServerConfig.layerTest(process.cwd(), { prefix: "authority-ws-" }).pipe(
          Layer.provide(NodeServices.layer),
        ),
      ),
    ),
    withCompanyPolicy,
  ),
);

it.effect("a verified schedule queues its own run behind an unverified active run", () =>
  Effect.gen(function* () {
    const w = yield* world();
    const active = yield* w.dispatch();
    expect(active.status).toBe("starting");
    yield* w.withScheduler(
      Effect.gen(function* () {
        const tasks = yield* Schedules.ScheduledTaskService;
        const { task } = yield* tasks.upsert(w.schedule).pipe(person);
        const before = yield* w.get(active);
        expect(before).toMatchObject({ personVerified: false });
        yield* tasks.runNow({ id: task.id }).pipe(person);
        expect((yield* w.latest).id).not.toBe(active.id);
        expect(yield* w.get(active)).toEqual(before);
        expect(yield* w.queued).toMatchObject({ personVerified: true });
      }),
    );
  }).pipe(Effect.provide(layer), withCompanyPolicy),
);

it.effect("a path edit during workspace prep revokes the run before the background release", () =>
  Effect.gen(function* () {
    const w = yield* world();
    const run = yield* w.dispatch({ type: "defer_start" }).pipe(person);
    const prepared = yield* Deferred.make<void>();
    const release = Deferred.await(prepared).pipe(
      Effect.andThen(
        w.threads.dispatch({
          type: "prepared-run.release",
          threadId,
          runId: run.id,
          commandId: CommandId.make("release"),
        }),
      ),
      person,
      Effect.forkChild,
    );
    yield* Effect.gen(function* () {
      const worker = yield* release;
      const before = yield* w.get(run);
      expect(run.status).toBe("preparing");
      expect(before).toMatchObject({ personVerified: true });
      yield* w.threads.dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make("path-edit"),
        threadId,
        worktreePath: "/another-workspace",
      });
      yield* Deferred.succeed(prepared, undefined);
      yield* Fiber.join(worker);
      expect((yield* w.latest).status).toBe("starting");
      const after = yield* w.get(run);
      expect(after).toMatchObject({ personVerified: false });
      expect(after!.revision).toBeGreaterThan(before!.revision);
    });
  }).pipe(Effect.provide(layer), withCompanyPolicy),
);

it.effect("a direct thread write revokes the bound schedule before it fires", () =>
  Effect.gen(function* () {
    const w = yield* world();
    yield* w.withScheduler(
      Effect.gen(function* () {
        const tasks = yield* Schedules.ScheduledTaskService;
        yield* tasks.upsert(w.schedule).pipe(person);
        const record = tasks.list().pipe(Effect.map((list) => list.tasks[0]!));
        const fire = Effect.gen(function* () {
          const { lastRunAt } = yield* record;
          yield* TestClock.adjust("65 seconds");
          yield* Effect.flatten(Ref.get(w.scheduledTick));
          // The tick forks each run, so wait until this one is recorded.
          yield* tasks.subscribeList().pipe(
            Stream.map((list) => list.tasks[0]!),
            Stream.filter(
              (task) => task.lastRunAt !== lastRunAt && task.lastRunStatus !== "running",
            ),
            Stream.runHead,
          );
          return yield* w.queued;
        });
        expect(yield* fire).toMatchObject({ personVerified: true });
        const first = yield* w.latest;
        yield* w.directMove;
        expect(yield* fire).toMatchObject({ personVerified: false });
        expect((yield* w.latest).id).not.toBe(first.id);
      }),
    );
  }).pipe(Effect.provide(layer), withCompanyPolicy),
);
