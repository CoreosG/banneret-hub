import { Features } from "./Features.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { AgentScope } from "@t3tools/shared/AgentScope";
import {
  type BanneretEnrolmentView,
  CommandId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import { CodexProviderCapabilitiesV2 } from "../orchestration-v2/Adapters/CodexAdapterV2.ts";
import * as CommandReceiptStore from "../orchestration-v2/CommandReceiptStore.ts";
import * as EffectOutbox from "../orchestration-v2/EffectOutbox.ts";
import * as EffectWorker from "../orchestration-v2/EffectWorker.ts";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import * as ProviderReplayHarness from "../orchestration-v2/testkit/ProviderReplayHarness.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import {
  ThreadManagementService,
  ThreadManagementThreadNotFoundError,
} from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import { makePause } from "./Pause.ts";
import { admission, chatDeliveryKey, makePauseStore } from "./PauseStore.ts";
import { BanneretEnrolment, type RelayEnrolment } from "./relay/Enrolment.ts";
import { RelayCallError } from "./relay/RelayClient.ts";

const heldDelivery = (id: string, dm = false, feature: "asks" | "teamChat" = "teamChat") => ({
  id,
  handle: "handle",
  reason: dm
    ? ("dm" as const)
    : feature === "asks"
      ? ("ask_result" as const)
      : ("mention" as const),
  feature,
  expiresAt: Date.parse("2999-01-01T00:00:00Z"),
});
const heldKey = (origin: string, id: string) => chatDeliveryKey(origin, "handle", id, false);

it.effect("keeps the switch across database reopen, and stops every running turn", () =>
  Effect.gen(function* () {
    const dir = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
    const filename = dir + "/pause.sqlite";
    const stopped: string[] = [];
    const threads = Layer.mock(ThreadManagementService)({
      interruptThread: (input) =>
        Effect.sync(() => {
          stopped.push(input.runId!);
          return { type: "no_active_run" } as const;
        }),
    });
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE orchestration_v2_projection_threads(thread_id TEXT,project_id TEXT,title TEXT)`;
      yield* sql`CREATE TABLE orchestration_v2_projection_runs(thread_id TEXT,run_id TEXT,status TEXT,ordinal INTEGER)`;
      yield* sql`INSERT INTO orchestration_v2_projection_threads VALUES ('a','project','First'),('b','project','Second')`;
      yield* sql`INSERT INTO orchestration_v2_projection_runs VALUES ('a','first','running',1),('b','second','waiting',2)`;
      const service = yield* makePause();
      yield* service.change({ kind: "pause" });
      expect(stopped).toEqual([]);
    }).pipe(Effect.provide(Layer.merge(NodeSqliteClient.layer({ filename }), threads)));
    yield* Effect.gen(function* () {
      const service = yield* makePause();
      expect(yield* service.status()).toMatchObject({ paused: true, held: 0 });
      yield* service.change({ kind: "stopAll" });
      expect(stopped).toEqual(["first", "second"]);
      expect(yield* service.change({ kind: "resume" })).toMatchObject({ paused: false, held: 0 });
    }).pipe(Effect.provide(Layer.merge(NodeSqliteClient.layer({ filename }), threads)));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("turning Pause off refuses Stop all and allows an existing pause to resume", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE orchestration_v2_projection_threads(thread_id TEXT,project_id TEXT,title TEXT)`;
    yield* sql`CREATE TABLE orchestration_v2_projection_runs(thread_id TEXT,run_id TEXT,status TEXT,ordinal INTEGER)`;
    const service = yield* makePause();
    yield* service.change({ kind: "pause" });
    yield* Effect.gen(function* () {
      const error = yield* Effect.flip(service.change({ kind: "stopAll" }));
      expect(error.code).toBe("feature_unavailable");
      expect(yield* service.change({ kind: "resumeLocal" })).toMatchObject({ paused: false });
    }).pipe(
      Effect.provideService(Features, {
        ...Features.defaultValue(),
        enabled: () => Effect.succeed(false),
      }),
    );
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        NodeSqliteClient.layer({ filename: ":memory:" }),
        Layer.mock(ThreadManagementService)({}),
      ),
    ),
  ),
);

it.effect("uses relay state across two machines and keeps each held queue local", () =>
  Effect.gen(function* () {
    const dir = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
    const origin = "https://relay.example.test";
    const view: BanneretEnrolmentView = {
      state: "configured",
      workspaceId: "company",
      relayOrigin: origin,
      displayName: "Example Company",
      me: {
        id: "p1",
        login: "test",
        admission: "member",
        role: { id: "staff", name: "Staff" },
        permissions: [],
      },
    };
    let agentsPaused = false;
    let failDispatch = false;
    const signedChat: RelayEnrolment["signedChat"] = (method, path, body) =>
      Effect.suspend(() => {
        if (path === "pause/company")
          return Effect.fail(
            new RelayCallError({
              status: 403,
              code: "role_permission_missing",
              message: "Requires relay.admin.",
              retryable: false,
            }),
          );
        if (method === "PUT" && path === "pause/personal")
          agentsPaused = (body as { paused: boolean }).paused;
        return Effect.succeed({
          status: 200,
          etag: undefined,
          bytes: new Uint8Array(),
          body: {
            agentsPaused,
            companyPaused: false,
            agentsReadMyDms: false,
            agentWakeDefault: "owner",
            agentAsks: { default: "approve", auto: [], maxTokens: 200000, maxSeconds: 900 },
          },
        });
      });
    const relay = {
      origin,
      signedChat,
      status: Effect.succeed(view),
      pauseSupport: Effect.succeed(true),
    } as unknown as RelayEnrolment;
    const enrolment = Layer.succeed(BanneretEnrolment, {
      ...BanneretEnrolment.defaultValue(),
      list: Effect.succeed([view]),
      relay: () => Effect.succeed(relay),
    });
    const threadId = ThreadId.make("chat");
    const projectId = ProjectId.make("project");
    const sent: string[] = [];
    const machines = ["a", "b"].map((machine) =>
      Layer.mergeAll(
        NodeSqliteClient.layer({ filename: dir + "/" + machine + ".sqlite" }),
        enrolment,
        Layer.mock(ThreadManagementService)({
          hasReceipt: () => Effect.succeed(false),
          getThreadShell: () =>
            Effect.succeed({
              id: threadId,
              projectId,
              modelSelection: { instanceId: "codex", model: "model" },
            } as unknown as NonNullable<
              Effect.Success<ReturnType<ThreadManagementService["Service"]["getThreadShell"]>>
            >),
          sendToThread: (input) =>
            Effect.gen(function* () {
              if (failDispatch) {
                return yield* new ThreadManagementThreadNotFoundError({ threadId, projectId });
              }
              sent.push(machine + ":" + input.text);
              return { delivery: "queued" } as Effect.Success<
                ReturnType<ThreadManagementService["Service"]["sendToThread"]>
              >;
            }),
        }),
      ),
    );
    for (const machine of machines) {
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`CREATE TABLE orchestration_v2_projection_threads(thread_id TEXT,project_id TEXT,title TEXT)`;
        yield* sql`CREATE TABLE orchestration_v2_projection_runs(thread_id TEXT,run_id TEXT,status TEXT,ordinal INTEGER)`;
        const store = yield* makePauseStore;
        yield* store.hold(
          heldKey(origin, "one"),
          threadId,
          projectId,
          "first",
          false,
          origin,
          heldDelivery("one"),
        );
        yield* store.hold(
          heldKey(origin, "two"),
          threadId,
          projectId,
          "second",
          true,
          origin,
          heldDelivery("two"),
        );
      }).pipe(Effect.provide(machine));
    }
    const a = machines[0]!;
    const b = machines[1]!;
    yield* Effect.gen(function* () {
      const service = yield* makePause(() => Effect.succeed(origin));
      expect(yield* service.change({ kind: "pause", relayOrigin: origin })).toMatchObject({
        paused: true,
        held: 2,
      });
      expect(yield* (yield* makePauseStore).paused).toBe(false);
    }).pipe(Effect.provide(a));
    yield* Effect.gen(function* () {
      const service = yield* makePause(() => Effect.succeed(origin));
      const store = yield* makePauseStore;
      expect(yield* service.status(origin)).toMatchObject({
        paused: true,
        held: 2,
        company: { name: "Example Company", canChange: false },
      });
      const refused = yield* Effect.flip(
        service.change({ kind: "company", relayOrigin: origin, paused: true }),
      );
      expect(refused).toMatchObject({ status: 403, code: "role_permission_missing" });
      expect(
        yield* store.whenRunning(Effect.succeed("started"), Effect.succeed("paused"), relay),
      ).toBe("paused");
      expect(yield* service.change({ kind: "resume", relayOrigin: origin })).toMatchObject({
        paused: false,
        held: 0,
      });
    }).pipe(Effect.provide(b));
    yield* Effect.gen(function* () {
      const service = yield* makePause(() => Effect.succeed(origin));
      const store = yield* makePauseStore;
      const threads = yield* ThreadManagementService;
      expect(yield* service.status(origin)).toMatchObject({ paused: false, held: 2 });
      yield* service.change({ kind: "pause" });
      failDispatch = true;
      expect(yield* Effect.flip(service.change({ kind: "resumeLocal" }))).toMatchObject({
        code: "held_delivery_failed",
      });
      expect(yield* service.status()).toMatchObject({ localPaused: true, held: 2 });
      expect(sent).toEqual(["b:first", "b:second"]);
      failDispatch = false;
      expect(yield* service.change({ kind: "resume" })).toMatchObject({
        localPaused: false,
        held: 0,
        targets: [],
      });
      yield* admission(store.drain(threads, () => Effect.succeed(origin)));
      expect(sent).toEqual(["b:first", "b:second", "a:first", "a:second"]);
      yield* store.hold(
        heldKey(origin, "unresolved"),
        threadId,
        projectId,
        "held",
        false,
        origin,
        heldDelivery("unresolved"),
      );
      yield* admission(store.drain(threads, () => Effect.undefined));
      expect(yield* store.held).toBe(1);
      expect(yield* store.discarded).toBe(0);
      yield* admission(store.drain(threads, () => Effect.succeed("https://other.example.test")));
      expect(yield* store.held).toBe(0);
      expect(yield* store.discarded).toBe(1);
      expect(sent).toHaveLength(4);
      const sql = yield* SqlClient.SqlClient;
      const [moved] = yield* sql<{
        body: string;
      }>`SELECT body FROM banneret_held WHERE id=${heldKey(origin, "unresolved")}`;
      expect(moved?.body).toBe("");
    }).pipe(Effect.provide(a));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "keeps held deliveries and receipts distinct for the same thread and delivery ID on two relays",
  () =>
    Effect.gen(function* () {
      const first = "https://first.example.test";
      const second = "https://second.example.test";
      const threadId = ThreadId.make("thread");
      const projectId = ProjectId.make("project");
      const key = (origin: string) => chatDeliveryKey(origin, "handle", "delivery", true);
      const relay = {
        origin: second,
        status: Effect.succeed({
          state: "configured",
          workspaceId: "workspace",
          relayOrigin: second,
        }),
        pauseSupport: Effect.succeed(true),
        signedChat: () =>
          Effect.succeed({
            status: 200,
            etag: undefined,
            bytes: new Uint8Array(),
            body: { agentsPaused: false, companyPaused: false },
          }),
      } satisfies Pick<RelayEnrolment, "origin" | "status" | "pauseSupport" | "signedChat">;
      const enrolment = {
        ...BanneretEnrolment.defaultValue(),
        list: Effect.succeed([]),
        relay: () => Effect.succeed(relay as unknown as RelayEnrolment),
      };
      yield* Effect.gen(function* () {
        const store = yield* makePauseStore;
        yield* store.hold(
          key(first),
          threadId,
          projectId,
          "first",
          false,
          first,
          heldDelivery("delivery", true),
        );
        yield* store.hold(
          key(first),
          threadId,
          projectId,
          "retry",
          false,
          first,
          heldDelivery("delivery", true),
        );
        yield* store.hold(
          key(second),
          threadId,
          projectId,
          "second",
          false,
          second,
          heldDelivery("delivery", true),
        );
        expect(yield* store.held).toBe(2);

        const sent: string[] = [];
        const drain = store.drain(
          {
            // The first dispatch left a receipt before dequeue. The thread has since moved.
            hasReceipt: (id) => Effect.succeed(id === key(first)),
            getThreadShell: () =>
              Effect.succeed({
                id: threadId,
                projectId,
                modelSelection: { instanceId: "codex", model: "model" },
              } as unknown as NonNullable<
                Effect.Success<ReturnType<ThreadManagementService["Service"]["getThreadShell"]>>
              >),
            sendToThread: ({ commandId, text }) =>
              Effect.sync(() => {
                expect(commandId).toBe(text === "second" ? key(second) : heldKey(second, "answer"));
                sent.push(text);
                return { delivery: "queued" } as Effect.Success<
                  ReturnType<ThreadManagementService["Service"]["sendToThread"]>
                >;
              }),
          },
          () => Effect.succeed(second),
        );
        yield* drain;
        expect(sent).toEqual(["second"]);
        expect(yield* store.held).toBe(0);
        yield* store.hold(
          heldKey(second, "answer"),
          threadId,
          projectId,
          "answer result",
          false,
          second,
          heldDelivery("answer", false, "asks"),
        );
        const features = Features.defaultValue();
        yield* drain.pipe(
          Effect.provideService(Features, {
            ...features,
            enabled: (feature, origin) =>
              feature === "asks" ? Effect.succeed(false) : features.enabled(feature, origin),
          }),
        );
        expect(sent).toEqual(["second"]);
        expect(yield* store.held).toBe(1);
        yield* drain;
        expect(sent).toEqual(["second", "answer result"]);
        expect(yield* store.held).toBe(0);
      }).pipe(Effect.provideService(BanneretEnrolment, enrolment));
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect("reports recovery and relay outages while preserving independent stop results", () =>
  Effect.gen(function* () {
    const origin = "https://relay.example.test";
    const view = { state: "configured", workspaceId: "workspace", relayOrigin: origin } as const;
    const calls: string[] = [];
    let online = false;
    let unreadable = ["ent-unreadable"];
    let interruptions = 0;
    const unreachable = new RelayCallError({
      code: "network",
      message: "Relay is offline.",
      status: 0,
      retryable: true,
    });
    const signedChat: RelayEnrolment["signedChat"] = (method, path) =>
      Effect.suspend(() => {
        calls.push(method + " " + path);
        return online
          ? Effect.succeed({
              status: 200,
              etag: undefined,
              bytes: new Uint8Array(),
              body: { agentsPaused: false, companyPaused: false },
            })
          : Effect.fail(unreachable);
      });
    const relay = {
      origin,
      signedChat,
      status: Effect.succeed(view),
      pauseSupport: Effect.succeed(true),
    } as unknown as RelayEnrolment;
    const enrolment = {
      ...BanneretEnrolment.defaultValue(),
      list: Effect.succeed([view]),
      unreadableWorkspaces: Effect.sync(() => unreadable),
      relay: () => Effect.succeed(relay),
    };
    const threads = Layer.mock(ThreadManagementService)({
      interruptThread: () =>
        Effect.sync(() => {
          interruptions++;
          return { type: "no_active_run" } as const;
        }),
    });
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE orchestration_v2_projection_threads(thread_id TEXT,project_id TEXT,title TEXT)`;
      yield* sql`CREATE TABLE orchestration_v2_projection_runs(thread_id TEXT,run_id TEXT,status TEXT,ordinal INTEGER)`;
      yield* sql`INSERT INTO orchestration_v2_projection_threads VALUES ('a','project','One turn')`;
      yield* sql`INSERT INTO orchestration_v2_projection_runs VALUES ('a','first','running',1)`;
      const service = yield* makePause();
      const store = yield* makePauseStore;
      expect(yield* service.status(origin)).toMatchObject({
        waiting: expect.stringContaining("Repair the join"),
      });
      online = true;
      expect(yield* store.whenRunning(Effect.succeed(true), Effect.succeed(false))).toBe(false);
      unreadable = [];
      online = false;
      expect(yield* service.status(origin)).toMatchObject({
        paused: false,
        waiting: expect.stringContaining(origin),
        running: [{ runId: "first" }],
      });
      const stopped = yield* service.change({ kind: "stopAll", relayOrigin: origin });
      expect(stopped).toMatchObject({
        localPaused: true,
        stop: { pauseError: unreachable.message },
      });
      expect(stopped).not.toHaveProperty("stop.interruptionError");
      expect(interruptions).toBe(1);
      online = true;
      expect(yield* service.status(origin)).not.toHaveProperty("waiting");
      expect(yield* service.change({ kind: "resumeLocal" })).toMatchObject({ paused: false });
      expect(calls).toContain("PUT pause/personal");
      expect(calls).not.toContain("PUT me/settings");
    }).pipe(
      Effect.provideService(BanneretEnrolment, enrolment),
      Effect.provide(Layer.merge(NodeSqliteClient.layer({ filename: ":memory:" }), threads)),
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("refuses pause writes when the relay does not advertise the resource", () =>
  Effect.gen(function* () {
    const origin = "https://relay.example.test";
    const view = { state: "configured", workspaceId: "workspace", relayOrigin: origin } as const;
    const requests: string[] = [];
    const signedChat: RelayEnrolment["signedChat"] = (method, path) =>
      Effect.sync(() => {
        requests.push(method + " " + path);
        return {
          status: 200,
          etag: undefined,
          bytes: new Uint8Array(),
          body: {
            agentsPaused: false,
            agentsReadMyDms: false,
            agentWakeDefault: "owner",
            agentAsks: { default: "approve", auto: [], maxTokens: 200000, maxSeconds: 900 },
          },
        };
      });
    let admin = false;
    const relay = {
      origin,
      signedChat,
      status: Effect.sync(() =>
        admin ? { ...view, me: { admission: "member", permissions: ["relay.admin"] } } : view,
      ),
      pauseSupport: Effect.succeed(false),
    } as unknown as RelayEnrolment;
    yield* Effect.gen(function* () {
      const service = yield* makePause();
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE orchestration_v2_projection_threads(thread_id TEXT,project_id TEXT,title TEXT)`;
      yield* sql`CREATE TABLE orchestration_v2_projection_runs(thread_id TEXT,run_id TEXT,status TEXT,ordinal INTEGER)`;
      expect(yield* service.status()).toMatchObject({ paused: false, targets: [] });
      expect(yield* service.change({ kind: "pause" })).toMatchObject({
        paused: true,
        localPaused: true,
        targets: [],
      });
      expect(yield* service.change({ kind: "resume" })).toMatchObject({
        paused: false,
        localPaused: false,
        targets: [],
      });
      expect(requests).toEqual([]);
      expect(yield* service.status(origin)).toMatchObject({
        targets: [{ relayOrigin: origin, supported: false }],
      });
      expect(
        yield* Effect.flip(service.change({ kind: "pause", relayOrigin: origin })),
      ).toMatchObject({ code: "pause_unsupported" });
      expect(
        yield* Effect.flip(service.change({ kind: "company", paused: true, relayOrigin: origin })),
      ).toMatchObject({ code: "pause_unsupported" });
      expect(requests).toEqual(["GET me/settings"]);
      // Only someone who could pause the company is told its relay is too old to.
      expect((yield* service.status(origin)).company).toBeUndefined();
      admin = true;
      expect((yield* service.status(origin)).company).toMatchObject({
        canChange: true,
        paused: false,
        supported: false,
      });
    }).pipe(
      Effect.provideService(BanneretEnrolment, {
        ...BanneretEnrolment.defaultValue(),
        list: Effect.succeed([view]),
        relay: () => Effect.succeed(relay),
      }),
      Effect.provide(
        Layer.merge(
          NodeSqliteClient.layer({ filename: ":memory:" }),
          Layer.mock(ThreadManagementService)({}),
        ),
      ),
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);

// One running turn. A turn that obeys Stop ends on the interrupt; a stuck one stays running.
const withRunningTurn = <A, E, R>(
  obeysStop: boolean,
  test: (forceStopped: ReadonlyArray<string>) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE orchestration_v2_projection_threads(thread_id TEXT,project_id TEXT,title TEXT)`;
    yield* sql`CREATE TABLE orchestration_v2_projection_runs(thread_id TEXT,run_id TEXT,status TEXT,ordinal INTEGER)`;
    yield* sql`INSERT INTO orchestration_v2_projection_threads VALUES ('a','project','One turn')`;
    yield* sql`INSERT INTO orchestration_v2_projection_runs VALUES ('a','first','running',1)`;
    const forceStopped: string[] = [];
    const threads = Layer.mock(ThreadManagementService)({
      interruptThread: () =>
        (obeysStop
          ? sql`UPDATE orchestration_v2_projection_runs SET status='interrupted'`.pipe(Effect.orDie)
          : Effect.void
        ).pipe(Effect.as({ type: "no_active_run" } as const)),
      forceStopThread: (input) =>
        Effect.sync(() => {
          forceStopped.push(input.runId!);
          return { outcome: "killed" as const, sharedWithThreadIds: [] };
        }),
      isRunTurnOpen: () => Effect.succeed(false),
    });
    return yield* test(forceStopped).pipe(Effect.provide(threads));
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" })));

it.effect("leaves a turn that stops on interrupt alone", () =>
  withRunningTurn(true, (forceStopped) =>
    Effect.gen(function* () {
      const service = yield* makePause();
      yield* service.change({ kind: "stopAll" });
      yield* TestClock.adjust("1 minute");
      expect(forceStopped).toEqual([]);
      expect(yield* service.status()).not.toHaveProperty("forceStopped");
    }),
  ),
);

it.effect("force stops a turn that ignores Stop after the grace period, and reports it", () =>
  withRunningTurn(false, (forceStopped) =>
    Effect.gen(function* () {
      const service = yield* makePause();
      yield* service.change({
        kind: "stop",
        threadId: ThreadId.make("a"),
        runId: RunId.make("first"),
      });
      yield* TestClock.adjust("20 seconds");
      // A repeated Stop keeps the first deadline.
      yield* service.change({ kind: "stopAll" });
      yield* TestClock.adjust("9 seconds");
      expect(forceStopped).toEqual([]);
      yield* TestClock.adjust("1 second");
      expect(forceStopped).toEqual(["first"]);
      // Another client's service reports it until a resume.
      const other = yield* makePause();
      expect(yield* other.status()).toMatchObject({
        forceStopped: [{ threadId: "a", runId: "first", title: "One turn" }],
      });
      expect(yield* other.change({ kind: "resume" })).not.toHaveProperty("forceStopped");
    }),
  ),
);

it.effect("cancels the force stop when Pause is released during the grace period", () =>
  withRunningTurn(false, (forceStopped) =>
    Effect.gen(function* () {
      const service = yield* makePause();
      yield* service.change({ kind: "stopAll" });
      yield* TestClock.adjust("10 seconds");
      // Released through another client's service, then paused again without Stop.
      yield* (yield* makePause()).change({ kind: "resumeLocal" });
      yield* service.change({ kind: "pause" });
      yield* TestClock.adjust("1 minute");
      expect(forceStopped).toEqual([]);
      // Released without this machine's resume, as a resume from another machine is.
      yield* service.change({ kind: "stopAll" });
      yield* (yield* makePauseStore).set(false);
      yield* TestClock.adjust("1 minute");
      expect(forceStopped).toEqual([]);
    }),
  ),
);

// The real orchestration stack. A provider can hang on Stop, accept it and carry on, or obey it.
it.effect.each([
  { by: "Pause", onStop: "never answers", followUp: "none", status: "running" },
  // Accepting Stop ends nothing, so the Stop stays pending.
  { by: "Pause", onStop: "accepts it and carries on", followUp: "none", status: "running" },
  { by: "Pause", onStop: "accepts it and carries on", followUp: "queued", status: "running" },
  // The run was ended without its turn, and a newer one is on the same session.
  { by: "Pause", onStop: "accepts it and carries on", followUp: "started", status: "interrupted" },
  { by: "Pause", onStop: "ends the turn", followUp: "none", status: "interrupted" },
  // The thread's own Stop kills nothing by itself.
  { by: "the thread", onStop: "accepts it and carries on", followUp: "none", status: "running" },
  { by: "the thread", onStop: "never answers", followUp: "none", status: "running" },
] as const)("30 s after Stop by $by, a provider that $onStop (follow-up: $followUp)", (provider) =>
  Effect.gen(function* () {
    const cwd = yield* checkpointWorkspace("pause-force-stop");
    const driver = ProviderDriverKind.make("codex");
    const instanceId = ProviderInstanceId.make("codex");
    const modelSelection = { instanceId, model: "gpt-5.1-codex" };
    const interrupted = yield* Deferred.make<void>();
    const closed: ProviderSessionId[] = [];
    const killed: string[] = [];
    let providerEvents: Queue.Queue<ProviderAdapter.ProviderAdapterV2Event>;
    const turnEnded = (
      providerThreadId: ProviderThreadId,
      providerTurnId: ProviderTurnId,
    ): ProviderAdapter.ProviderAdapterV2Event => ({
      type: "turn.terminal",
      driver,
      providerThreadId,
      providerTurnId,
      runOrdinal: 1,
      status: "interrupted",
      failure: null,
      threadDisposition: "reusable",
    });
    const adapter: ProviderAdapter.ProviderAdapterV2["Service"] = {
      instanceId,
      driver,
      getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
      planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
      openSession: ({ providerSessionId }) =>
        Effect.gen(function* () {
          const now = yield* DateTime.now;
          const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
          providerEvents = events;
          yield* Effect.addFinalizer(() => Effect.sync(() => closed.push(providerSessionId)));
          return {
            instanceId,
            driver,
            providerSessionId,
            providerSession: {
              id: providerSessionId,
              driver,
              providerInstanceId: instanceId,
              status: "ready",
              cwd,
              model: modelSelection.model,
              capabilities: CodexProviderCapabilitiesV2,
              createdAt: now,
              updatedAt: now,
              lastError: null,
            },
            events: Stream.fromQueue(events),
            ensureThread: ({ threadId }) =>
              Effect.succeed({
                id: ProviderThreadId.make(`provider-thread:${threadId}`),
                driver,
                providerInstanceId: instanceId,
                providerSessionId,
                appThreadId: threadId,
                ownerNodeId: null,
                nativeThreadRef: { driver, nativeId: "native-thread", strength: "strong" },
                nativeConversationHeadRef: null,
                status: "idle",
                firstRunOrdinal: null,
                lastRunOrdinal: null,
                handoffIds: [],
                forkedFrom: null,
                createdAt: now,
                updatedAt: now,
              }),
            resumeThread: ({ providerThread }) => Effect.succeed(providerThread),
            startTurn: (turn) =>
              Queue.offer(events, {
                type: "provider_turn.updated",
                driver,
                providerTurn: {
                  id: ProviderTurnId.make(`provider-turn:${turn.attemptId}`),
                  providerThreadId: turn.providerThread.id,
                  nodeId: turn.rootNodeId,
                  runAttemptId: turn.attemptId,
                  nativeTurnRef: { driver, nativeId: "native-turn", strength: "strong" },
                  ordinal: turn.providerTurnOrdinal,
                  status: "running",
                  startedAt: now,
                  completedAt: null,
                },
              }),
            interruptTurn: (stop) =>
              Deferred.succeed(interrupted, undefined).pipe(
                Effect.andThen(
                  provider.onStop === "never answers"
                    ? Effect.never
                    : provider.onStop === "ends the turn"
                      ? Queue.offer(events, turnEnded(stop.providerThread.id, stop.providerTurnId))
                      : Effect.void,
                ),
              ),
            steerTurn: () => Effect.die("unused"),
            respondToRuntimeRequest: () => Effect.die("unused"),
            readThreadSnapshot: () => Effect.die("unused"),
            rollbackThread: () => Effect.die("unused"),
            forkThread: () => Effect.die("unused"),
          };
        }),
    };
    const database = SqlitePersistence.layerMemory;
    const stack = ThreadManagement.layer.pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          database,
          ProjectionStore.layer.pipe(
            Layer.provide(NodeCrypto.layerDigest),
            Layer.provide(database),
          ),
          EventStore.layer.pipe(Layer.provide(database)),
          EffectOutbox.layer.pipe(Layer.provide(database)),
          ProviderReplayHarness.layerWithRegistry(
            { name: "pause-force-stop" },
            ProviderAdapterRegistry.layerFromAdapters([adapter]),
            { databaseLayer: database, runEffectWorker: false },
          ),
        ),
      ),
      Layer.provideMerge(ServerSettings.layerTest()),
      Layer.provideMerge(CommandReceiptStore.layer.pipe(Layer.provide(database))),
      Layer.provide(
        Layer.succeed(AgentScope, {
          ...AgentScope.defaultValue(),
          kill: (threadId) => Effect.sync(() => (killed.push(threadId), false)),
        }),
      ),
    );

    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const sessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const threads = yield* ThreadManagementService;
      const threadId = ThreadId.make("thread:pause-force-stop");
      const run = orchestrator
        .getThreadProjection(threadId)
        .pipe(Effect.map((projection) => projection.runs[0]!));
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create:pause-force-stop"),
        threadId,
        projectId: ProjectId.make("project:pause-force-stop"),
        title: "Ignores Stop",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: cwd,
        createdBy: "user",
        creationSource: "web",
      });
      const turnRunning = yield* orchestrator.streamDomainEvents.pipe(
        Stream.filter(
          (event) => event.type === "provider-turn.updated" && event.payload.status === "running",
        ),
        Stream.take(1),
        Stream.runDrain,
        Effect.forkScoped,
      );
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("send:pause-force-stop"),
        threadId,
        messageId: MessageId.make("message:pause-force-stop"),
        text: "work",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      yield* worker.drain();
      yield* Fiber.join(turnRunning);
      const session = (yield* orchestrator.getThreadProjection(threadId)).providerThreads[0]!
        .providerSessionId!;

      const forced = yield* Deferred.make<string>();
      const service = yield* makePause().pipe(
        Effect.provideService(ThreadManagementService, {
          ...threads,
          forceStopThread: (input, options) =>
            threads
              .forceStopThread(input, options)
              .pipe(Effect.tap(({ outcome }) => Deferred.succeed(forced, outcome))),
        }),
      );
      const followUp = (dispatchMode: "queue_after_active" | "start_immediately") =>
        orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("send:follow-up"),
          threadId,
          messageId: MessageId.make("message:follow-up"),
          text: "more work",
          attachments: [],
          dispatchMode: { type: dispatchMode },
          createdBy: "user",
          creationSource: "web",
        });
      const stopRequest = orchestrator.getThreadProjection(threadId).pipe(
        Effect.map((projection) => {
          const item = projection.turnItems.find((item) => item.type === "run_interrupt_request");
          return item?.type === "run_interrupt_request" ? item : undefined;
        }),
      );
      if (provider.by === "Pause") yield* service.change({ kind: "stopAll" });
      else
        yield* threads.interruptThread({
          projectId: ProjectId.make("project:pause-force-stop"),
          threadId,
          runId: (yield* run).id,
          commandId: CommandId.make("stop:thread"),
        });
      // The polite Stop reaches the provider, then waits for the turn to end.
      const politeStop = yield* worker.drain().pipe(Effect.forkScoped);
      yield* Deferred.await(interrupted);
      yield* TestClock.adjust("10 seconds");
      if (provider.followUp === "queued") yield* followUp("queue_after_active");
      if (provider.followUp === "started") {
        const [turn] = (yield* orchestrator.getThreadProjection(threadId)).providerTurns;
        yield* orchestrator.dispatch({
          type: "thread.background-work.settle",
          commandId: CommandId.make("settle:without-the-turn"),
          threadId,
          providerThreadId: turn!.providerThreadId,
          providerTurnId: turn!.id,
        });
        yield* TestClock.adjust("1 second");
        yield* Fiber.join(politeStop);
        yield* followUp("start_immediately");
        yield* worker.drain();
        yield* TestClock.adjust(18_000);
      } else {
        yield* TestClock.adjust(19_000);
      }
      expect((yield* run).status).toBe(provider.status);
      expect(yield* sessions.isLive(session)).toBe(true);
      expect((yield* stopRequest)?.unresponsiveAt).toBeUndefined();
      expect(killed).toEqual([]);

      yield* TestClock.adjust("1 second");
      if (provider.by === "the thread") {
        // Past the grace period the person is offered Force stop.
        yield* Fiber.join(politeStop);
        expect((yield* stopRequest)?.unresponsiveAt).toBeDefined();
        expect((yield* run).status).toBe("running");
        yield* TestClock.adjust("1 minute");
        expect(killed).toEqual([]);
        expect(yield* sessions.isLive(session)).toBe(true);
        if (provider.onStop === "never answers") {
          // The provider ends the turn after all, which clears the offer.
          const ended = yield* orchestrator.streamDomainEvents.pipe(
            Stream.filter(
              (event) => event.type === "run.updated" && event.payload.status === "interrupted",
            ),
            Stream.take(1),
            Stream.runDrain,
            Effect.forkScoped,
          );
          const [turn] = (yield* orchestrator.getThreadProjection(threadId)).providerTurns;
          yield* Queue.offer(providerEvents, turnEnded(turn!.providerThreadId, turn!.id));
          yield* Fiber.join(ended);
        } else {
          yield* threads.forceStopThread({ threadId, runId: (yield* run).id });
          expect(yield* sessions.isLive(session)).toBe(false);
        }
        expect((yield* run).status).toBe("interrupted");
        // The result is what takes the notice down on web and mobile.
        const { turnItems } = yield* orchestrator.getThreadProjection(threadId);
        expect(turnItems.some((item) => item.type === "run_interrupt_result")).toBe(true);
        return;
      }
      if (provider.onStop === "ends the turn") {
        yield* Fiber.join(politeStop);
        yield* TestClock.adjust("1 minute");
        expect(killed).toEqual([]);
        expect(yield* sessions.isLive(session)).toBe(true);
        expect(yield* service.status()).not.toHaveProperty("forceStopped");
        return;
      }
      expect(yield* Deferred.await(forced)).toBe("released");
      yield* TestClock.adjust("1 second");
      yield* Fiber.join(politeStop);
      yield* worker.drain();
      expect((yield* run).status).toBe("interrupted");
      expect(closed).toEqual([session]);
      const later = (yield* orchestrator.getThreadProjection(threadId)).runs[1];
      // A queued follow-up starts on a fresh session. One already on the stuck session ends with it.
      expect(later?.status).toBe(
        { none: undefined, queued: "running", started: "failed" }[provider.followUp],
      );
      expect(yield* sessions.isLive(session)).toBe(provider.followUp === "queued");
      expect(killed).toEqual(provider.followUp === "started" ? [] : [threadId]);
      expect(yield* service.status()).toMatchObject({
        forceStopped: [{ threadId, title: "Ignores Stop" }],
      });
    }).pipe(Effect.provide(stack));
  }).pipe(Effect.provide(NodeServices.layer)),
);
