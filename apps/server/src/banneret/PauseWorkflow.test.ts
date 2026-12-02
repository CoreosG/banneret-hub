import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as WorkflowEngine from "../workflows/WorkflowEngine.ts";
import { WorkflowAgents } from "../workflows/WorkflowAgents.ts";
import { Workflows } from "../workflows/Workflows.ts";
import { Tick, every } from "../workflows/triggers.ts";
import { workflow } from "../workflows/workflow.ts";
import { makePauseStore } from "./PauseStore.ts";
import { BanneretEnrolment, type RelayEnrolment } from "./relay/Enrolment.ts";

it.effect("holds unscoped workflow schedules only while the machine is paused", () =>
  Effect.gen(function* () {
    const origin = "https://relay.example.test";
    const view = { state: "configured", workspaceId: "workspace", relayOrigin: origin } as const;
    let reads = 0;
    const signedChat: RelayEnrolment["signedChat"] = () =>
      Effect.sync(() => {
        reads += 1;
        return {
          status: 200,
          etag: undefined,
          bytes: new Uint8Array(),
          body: { agentsPaused: true, companyPaused: false },
        };
      });
    const relay = {
      origin,
      signedChat,
      status: Effect.succeed(view),
      pauseSupport: Effect.succeed(true),
    } as unknown as RelayEnrolment;
    const enrolled = {
      ...BanneretEnrolment.defaultValue(),
      list: Effect.succeed([view]),
      relay: () => Effect.succeed(relay),
    };
    const schedules = ["first", "second"].map((name) =>
      workflow(name, { version: 1, payload: Tick, triggers: [every("1 hour")] }, () => Effect.void),
    );
    const engine = WorkflowEngine.layer(schedules).pipe(
      Layer.provideMerge(SqlitePersistence.layerMemory),
      Layer.provide(Layer.succeed(BanneretEnrolment, enrolled)),
      Layer.provide(NodeCrypto.layer),
      Layer.provide(Layer.mock(WorkflowAgents)({})),
    );
    yield* Effect.raceFirst(
      Effect.gen(function* () {
        const workflows = yield* Workflows;
        const sql = yield* SqlClient.SqlClient;
        const pause = yield* makePauseStore;
        yield* pause.set(true);
        yield* workflows.sweep;
        yield* sql`UPDATE workflow_triggers SET next_at='1970-01-01T00:00:00.000Z'`;
        yield* workflows.sweep;
        assert.deepStrictEqual(yield* workflows.list(), []);
        yield* pause.set(false);
        yield* workflows.sweep;
        assert.deepStrictEqual((yield* workflows.list()).map((run) => run.workflow).sort(), [
          "first",
          "second",
        ]);
        assert.strictEqual(reads, 0);
      }).pipe(Effect.provide(engine), Effect.scoped),
      Effect.forever(TestClock.adjust("1 second")),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);
