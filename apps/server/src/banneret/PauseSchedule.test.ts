import * as Scheduler from "../scheduling/Scheduler.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import { ScheduledTaskUpsertInput, type BanneretEnrolmentView } from "@t3tools/contracts";
import { PauseWorkspace } from "./PauseWorkspace.ts";
import { makePauseStore } from "./PauseStore.ts";
import { BanneretEnrolment, type RelayEnrolment } from "./relay/Enrolment.ts";
import { RelayCallError } from "./relay/RelayClient.ts";
const decodeInput = Schema.decodeUnknownEffect(ScheduledTaskUpsertInput);

it.effect.each(["Solo", "Enterprise"] as const)(
  "skips automatic task dispatch during a %s personal pause",
  (mode) =>
    Effect.gen(function* () {
      let agentsPaused = false;
      let companyPaused = false;
      let reachable = true;
      const origin = "https://relay.example.test";
      const view: BanneretEnrolmentView = {
        state: "configured",
        workspaceId: "company",
        relayOrigin: origin,
      };
      const signedChat: RelayEnrolment["signedChat"] = () =>
        Effect.suspend(() =>
          reachable
            ? Effect.succeed({
                status: 200,
                etag: undefined,
                bytes: new Uint8Array(),
                body: {
                  agentsPaused,
                  companyPaused,
                  agentsReadMyDms: false,
                  agentWakeDefault: "owner",
                  agentAsks: { default: "approve", auto: [], maxTokens: 200000, maxSeconds: 900 },
                },
              })
            : Effect.fail(
                new RelayCallError({
                  status: 0,
                  code: "network",
                  message: "Offline.",
                  retryable: true,
                }),
              ),
        );
      const relay = {
        origin,
        signedChat,
        status: Effect.succeed(view),
        pauseSupport: Effect.succeed(true),
      } as unknown as RelayEnrolment;
      const layerDependencies = Layer.mergeAll(
        Layer.succeed(BanneretEnrolment, {
          ...BanneretEnrolment.defaultValue(),
          list: Effect.succeed([view]),
          relay: () => Effect.succeed(relay),
        }),
        Layer.succeed(PauseWorkspace, () => Effect.succeed(mode === "Enterprise" ? origin : null)),
        NodeCrypto.layer,
        Scheduler.layer,
        ManagedPolicy.layerTest(),
        Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
        Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
          namedProjectsRoot: "/projects",
          isScratchProject: () => Effect.succeed(false),
        }),
        Layer.mock(ThreadManagementService.ThreadManagementService)({}),
        Layer.mock(SecretRequests.SecretRequests)({}),
      );
      yield* Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        const pause = yield* makePauseStore;
        const task = yield* service.upsert(
          yield* decodeInput({
            commandId: "paused-task",
            title: "Review",
            prompt: "Review changes",
            enabled: true,
            schedule: { type: "interval", everyMs: 60000 },
            projectId: "project",
            workspaceStrategy: { type: "root" },
            modelSelection: { instanceId: "codex", model: "gpt-5.4" },
            runtimeMode: "full-access",
            interactionMode: "default",
          }),
        );
        if (mode === "Enterprise") agentsPaused = true;
        else {
          agentsPaused = true;
          yield* pause.set(true);
        }
        yield* TestClock.adjust("65 seconds");
        expect((yield* service.list()).tasks[0]?.runCount).toBe(0);
        expect((yield* service.list()).tasks[0]?.nextRunAt).toBe(task.task.nextRunAt);
        if (mode === "Enterprise") {
          agentsPaused = false;
          reachable = false;
          yield* TestClock.adjust("6 seconds");
          expect((yield* service.list()).tasks[0]?.runCount).toBe(0);
          reachable = true;
          companyPaused = true;
          expect(
            yield* pause.whenRunning(Effect.succeed("started"), Effect.succeed("paused"), relay),
          ).toBe("paused");
        } else {
          yield* pause.set(false);
        }
        yield* TestClock.adjust("6 seconds");
        expect((yield* service.list()).tasks[0]?.runCount).toBe(1);
        if (mode === "Solo") {
          reachable = false;
          yield* TestClock.adjust("65 seconds");
          expect((yield* service.list()).tasks[0]?.runCount).toBe(2);
        }
      }).pipe(
        Effect.provide(ScheduledTaskService.layer.pipe(Layer.provideMerge(layerDependencies))),
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);
