import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  type ScheduledTaskId,
  ThreadId,
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
  type OrchestrationV2ServerCommand,
  type ScheduledTaskUpsertInput,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";
import * as SqlClient from "effect/sql/SqlClient";
import * as Sink from "../orchestration-v2/EventSink.ts";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import { ThreadLaunchService } from "../orchestration-v2/ThreadLaunchService.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import * as Schedules from "../scheduledTasks/ScheduledTaskService.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import { SecretRequests } from "../secrets/SecretRequests.ts";
import { VerifiedInputAuthor } from "./messageProvenance.ts";
import { prepareEvent } from "./orchestratorHooks.ts";
import { currentWorkAuthority } from "./workAuthority.ts";

const threadId = ThreadId.make("authority-interleavings");
const projectId = ProjectId.make("project");
const providerInstanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId: providerInstanceId, model: "test" };
const person = Effect.provideService(VerifiedInputAuthor, "user");

const projection = Sink.layer.pipe(
  Layer.provideMerge(Layer.merge(EventStore.layer, ProjectionStore.layer)),
  Layer.provide(NodeCrypto.layer),
  Layer.provideMerge(Sqlite.layerMemory),
);

const world = Effect.fn(function* () {
  const sink = yield* Sink.EventSinkV2;
  const sql = yield* SqlClient.SqlClient;
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const now = yield* DateTime.now;
  const thread: OrchestrationV2AppThread = {
    id: threadId,
    projectId,
    providerInstanceId,
    modelSelection,
    title: "Work",
    createdBy: "agent",
    creationSource: "server",
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
    forkedFrom: null,
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    deletedAt: null,
    settledOverride: null,
    settledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    lastVisitedAt: null,
  };
  yield* sink.write({
    events: [
      {
        id: EventId.make("thread"),
        type: "thread.created",
        threadId,
        occurredAt: now,
        payload: thread,
      },
    ],
  });
  let sequence = 0;
  const writeRun = (params: {
    raw: Omit<Extract<OrchestrationV2DomainEvent, { type: "run.created" | "run.updated" }>, "id">;
    command: OrchestrationV2ServerCommand;
  }) =>
    prepareEvent(params.command, params.raw).pipe(
      Effect.flatMap((event) =>
        sink.write({
          events: [
            {
              ...event,
              id: EventId.make(`event-${++sequence}`),
            },
          ],
        }),
      ),
    );
  let ordinal = 0;
  const enqueue = Effect.fn(function* (
    status: OrchestrationV2Run["status"],
    messageId = MessageId.make(`prompt-${ordinal + 1}`),
    scheduledTaskId?: ScheduledTaskId,
  ) {
    const run: OrchestrationV2Run = {
      id: RunId.make(`run-${++ordinal}`),
      ordinal,
      threadId,
      providerInstanceId,
      modelSelection,
      providerThreadId: null,
      userMessageId: messageId,
      rootNodeId: null,
      activeAttemptId: null,
      status,
      requestedAt: now,
      startedAt: null,
      completedAt: null,
      checkpointId: null,
      contextHandoffId: null,
    };
    yield* writeRun({
      raw: { type: "run.created", threadId, runId: run.id, occurredAt: now, payload: run },
      command: {
        type: "message.dispatch",
        threadId,
        messageId,
        scheduledTaskId,
        commandId: CommandId.make(run.id),
      } as OrchestrationV2ServerCommand,
    });
    return run;
  });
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
    Layer.mock(ThreadManagementService)({
      sendToThread: (input) =>
        enqueue("queued", input.messageId, input.scheduledTaskId).pipe(
          Effect.orDie,
          Effect.as({} as never),
        ),
      getThreadShell: () =>
        store.getThread(threadId).pipe(
          Effect.orDie,
          Effect.map((stored) => stored as never),
        ),
      getThreadRecords: () => Effect.succeed({ runs: [], messages: [] } as never),
      getProjectThreadRecords: () =>
        Effect.succeed({ runs: [], messages: [], turnItems: [] } as never),
    }),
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
  const get = (run: RunId) => currentWorkAuthority(threadId, run);
  const queued = () => get(RunId.make(`run-${ordinal}`));
  const moveWorktree = sql`UPDATE orchestration_v2_projection_threads
    SET payload_json = json_set(payload_json, '$.worktreePath', '/other-worktree')
    WHERE thread_id = ${threadId}`;
  return {
    enqueue,
    writeRun,
    get,
    queued,
    schedule,
    withScheduler,
    moveWorktree,
    now,
    scheduledTick,
  };
});

it.effect("a verified schedule queues its own run behind an unverified active run", () =>
  Effect.gen(function* () {
    const w = yield* world();
    const active = yield* w.enqueue("running");
    yield* w.withScheduler(
      Effect.gen(function* () {
        const tasks = yield* Schedules.ScheduledTaskService;
        const { task } = yield* tasks.upsert(w.schedule).pipe(person);
        const before = yield* w.get(active.id);
        expect(before).toMatchObject({ personVerified: false });
        yield* tasks.runNow({ id: task.id }).pipe(person);
        expect(yield* w.get(active.id)).toEqual(before);
        expect(yield* w.queued()).toMatchObject({ personVerified: true });
      }),
    );
  }).pipe(Effect.provide(projection)),
);

it.effect("a path edit during workspace prep revokes the run before the background release", () =>
  Effect.gen(function* () {
    const w = yield* world();
    const run = yield* w.enqueue("preparing").pipe(person);
    const start = yield* Deferred.make<void>();
    const prepared = yield* Deferred.make<void>();
    const release = yield* Effect.gen(function* () {
      yield* Deferred.succeed(start, undefined);
      yield* Deferred.await(prepared);
      yield* w.writeRun({
        raw: {
          type: "run.updated",
          threadId,
          runId: run.id,
          occurredAt: w.now,
          payload: { ...run, status: "starting" },
        },
        command: {
          type: "prepared-run.release",
          threadId,
          runId: run.id,
          commandId: CommandId.make("release"),
        },
      });
    }).pipe(person, Effect.forkChild);
    yield* Deferred.await(start);
    const before = yield* w.get(run.id);
    expect(before).toMatchObject({ personVerified: true });
    yield* w.moveWorktree;
    yield* Deferred.succeed(prepared, undefined);
    yield* Fiber.join(release);
    const after = yield* w.get(run.id);
    expect(after).toMatchObject({ personVerified: false });
    expect(after!.revision).toBeGreaterThan(before!.revision);
  }).pipe(Effect.provide(projection)),
);

it.effect("a direct thread write revokes the bound schedule before it fires", () =>
  Effect.gen(function* () {
    const w = yield* world();
    yield* w.withScheduler(
      Effect.gen(function* () {
        const tasks = yield* Schedules.ScheduledTaskService;
        const { task } = yield* tasks.upsert(w.schedule).pipe(person);
        const fire = TestClock.adjust("65 seconds").pipe(
          Effect.andThen(Effect.flatten(Ref.get(w.scheduledTick))),
          Effect.andThen(Effect.suspend(w.queued)),
        );
        expect(yield* fire).toMatchObject({ personVerified: true });
        yield* w.moveWorktree;
        expect(yield* fire).toMatchObject({ personVerified: false });
        yield* tasks.upsert({ ...w.schedule, id: task.id }).pipe(person);
        expect(yield* fire).toMatchObject({ personVerified: true });
      }),
    );
  }).pipe(Effect.provide(projection)),
);
