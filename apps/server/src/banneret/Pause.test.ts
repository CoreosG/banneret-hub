import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { type BanneretEnrolmentView, ProjectId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { makePause } from "./Pause.ts";
import { admission, makePauseStore } from "./PauseStore.ts";
import { BanneretEnrolment, type RelayEnrolment } from "./relay/Enrolment.ts";
import { RelayCallError } from "./relay/RelayClient.ts";

it.effect("keeps the switch and FIFO across database reopen, and stops every running turn", () =>
  Effect.gen(function* () {
    const dir = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
    const filename = dir + "/pause.sqlite";
    const sent: string[] = [],
      stopped: string[] = [];
    const projectId = ProjectId.make("project");
    const threadId = ThreadId.make("chat");
    const threads = Layer.mock(ThreadManagementService)({
      hasReceipt: () => Effect.succeed(false),
      getThreadShell: () =>
        Effect.succeed({ id: threadId, projectId } as NonNullable<
          Effect.Success<ReturnType<ThreadManagementService["Service"]["getThreadShell"]>>
        >),
      sendToThread: (input) =>
        Effect.sync(() => {
          sent.push(input.text);
          return { delivery: "queued" } as Effect.Success<
            ReturnType<ThreadManagementService["Service"]["sendToThread"]>
          >;
        }),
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
      const store = yield* makePauseStore;
      yield* store.hold("a", threadId, projectId, "First", false);
      yield* store.hold("b", threadId, projectId, "Second", true);
    }).pipe(Effect.provide(Layer.merge(NodeSqliteClient.layer({ filename }), threads)));
    yield* Effect.gen(function* () {
      const service = yield* makePause();
      expect(yield* service.status()).toMatchObject({ paused: true, held: 2 });
      yield* service.change({ kind: "stopAll" });
      expect(stopped).toEqual(["first", "second"]);
      expect(sent).toEqual([]);
      expect(yield* service.change({ kind: "resume" })).toMatchObject({ paused: false, held: 0 });
      expect(sent).toEqual(["First", "Second"]);
    }).pipe(Effect.provide(Layer.merge(NodeSqliteClient.layer({ filename }), threads)));
  }).pipe(Effect.provide(NodeServices.layer)),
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
    const signedChat: RelayEnrolment["signedChat"] = (method, path, body) =>
      Effect.suspend(() => {
        if (path === "agents/pause")
          return Effect.fail(
            new RelayCallError({
              status: 403,
              code: "role_permission_missing",
              message: "Requires relay.admin.",
              retryable: false,
            }),
          );
        if (method === "PATCH") agentsPaused = (body as { agentsPaused: boolean }).agentsPaused;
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
    const relay = { origin, signedChat, status: Effect.succeed(view) } as RelayEnrolment;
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
            Effect.succeed({ id: threadId, projectId } as NonNullable<
              Effect.Success<ReturnType<ThreadManagementService["Service"]["getThreadShell"]>>
            >),
          sendToThread: (input) =>
            Effect.sync(() => {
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
        yield* store.hold("one", threadId, projectId, "first", false);
        yield* store.hold("two", threadId, projectId, "second", true);
      }).pipe(Effect.provide(machine));
    }
    const a = machines[0]!;
    const b = machines[1]!;
    yield* Effect.gen(function* () {
      const service = yield* makePause();
      expect(yield* service.change({ kind: "pause" })).toMatchObject({ paused: true, held: 2 });
      expect(yield* (yield* makePauseStore).paused).toBe(false);
    }).pipe(Effect.provide(a));
    yield* Effect.gen(function* () {
      const service = yield* makePause();
      const store = yield* makePauseStore;
      expect(yield* service.status()).toMatchObject({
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
      expect(yield* service.change({ kind: "resume" })).toMatchObject({ paused: false, held: 0 });
    }).pipe(Effect.provide(b));
    yield* Effect.gen(function* () {
      const service = yield* makePause();
      const store = yield* makePauseStore;
      const threads = yield* ThreadManagementService;
      expect(yield* service.status()).toMatchObject({ paused: false, held: 2 });
      yield* admission(store.drain(threads));
      yield* admission(store.drain(threads));
      expect(sent).toEqual(["b:first", "b:second", "a:first", "a:second"]);
    }).pipe(Effect.provide(a));
  }).pipe(Effect.provide(NodeServices.layer)),
);
