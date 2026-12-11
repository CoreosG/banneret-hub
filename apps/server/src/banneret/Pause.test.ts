import { Features } from "./Features.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { type BanneretEnrolmentView, ProjectId, RunId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import {
  ThreadManagementService,
  ThreadManagementThreadNotFoundError,
} from "../orchestration-v2/ThreadManagementService.ts";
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
