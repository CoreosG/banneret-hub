import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import {
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2Actor,
  type ScheduledTaskUpsertInput,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import { ThreadLaunchService } from "../orchestration-v2/ThreadLaunchService.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import * as Schedules from "../scheduledTasks/ScheduledTaskService.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import { SecretRequests } from "../secrets/SecretRequests.ts";
import { VerifiedInputAuthor } from "./messageProvenance.ts";

it.effect("only verified schedule writes carry person provenance into subsequent runs", () =>
  Effect.gen(function* () {
    const projectId = ProjectId.make("schedule-project");
    const threadId = ThreadId.make("schedule-thread");
    const dispatched: (OrchestrationV2Actor | undefined)[] = [];
    const deliveryAuthors: OrchestrationV2Actor[] = [];
    const record = (author: OrchestrationV2Actor | undefined) =>
      Effect.gen(function* () {
        dispatched.push(author);
        deliveryAuthors.push(yield* VerifiedInputAuthor);
      });
    const fixtures = Layer.mergeAll(
      ManagedPolicy.layerTest(),
      Layer.mock(ThreadLaunchService)({
        launch: (input) => record(input.createdBy).pipe(Effect.as({ threadId } as never)),
      }),
      Layer.mock(ThreadManagementService)({
        sendToThread: (input) => record(input.createdBy).pipe(Effect.as({} as never)),
        getThreadShell: () =>
          Effect.succeed({ projectId, archivedAt: null, deletedAt: null } as never),
        getProjectThreadRecords: () =>
          Effect.succeed({ runs: [], messages: [], turnItems: [] } as never),
      }),
      Layer.mock(SecretRequests)({}),
      Layer.mock(ManagedProjectFolders)({
        namedProjectsRoot: "/projects",
        isScratchProject: () => Effect.succeed(false),
      }),
      NodeCrypto.layer,
      Scheduler.layer,
    );
    yield* Effect.gen(function* () {
      const schedules = yield* Schedules.ScheduledTaskService;
      const sql = yield* SqlClient.SqlClient;
      const input = {
        title: "Check progress",
        prompt: "Update the notes",
        enabled: true,
        schedule: { type: "interval", everyMs: 60_000 },
        projectId,
        threadMode: "new_thread",
        workspaceStrategy: { type: "root" },
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "test" },
        runtimeMode: "full-access",
        interactionMode: "default",
        createdBy: "user",
      } as const satisfies ScheduledTaskUpsertInput;
      const { task: unverified } = yield* schedules.upsert(input);
      expect(unverified.createdBy).toBe("agent");
      yield* schedules.runNow({ id: unverified.id });

      const { task: verified } = yield* schedules
        .upsert({
          ...input,
          threadMode: "continue",
          threadId,
        })
        .pipe(Effect.provideService(VerifiedInputAuthor, "user"));
      expect(verified.createdBy).toBe("user");
      yield* schedules
        .runNow({ id: verified.id })
        .pipe(Effect.provideService(VerifiedInputAuthor, "user"));
      yield* schedules.runNow({ id: verified.id });

      const { task: disabled } = yield* schedules.setEnabled({ id: verified.id, enabled: false });
      expect(disabled.createdBy).toBe("user");
      const { task: enabledByAgent } = yield* schedules.setEnabled({
        id: verified.id,
        enabled: true,
      });
      expect(enabledByAgent.createdBy).toBe("agent");
      yield* schedules
        .runNow({ id: verified.id })
        .pipe(Effect.provideService(VerifiedInputAuthor, "user"));
      yield* schedules.setEnabled({ id: verified.id, enabled: false });
      const { task: enabledByPerson } = yield* schedules
        .setEnabled({ id: verified.id, enabled: true })
        .pipe(Effect.provideService(VerifiedInputAuthor, "user"));
      expect(enabledByPerson.createdBy).toBe("user");

      const { task: edited } = yield* schedules.upsert({
        ...input,
        id: verified.id,
        threadMode: "continue",
        threadId,
        schedule: { type: "interval", everyMs: 120_000 },
      });
      expect(edited.createdBy).toBe("agent");
      yield* schedules.runNow({ id: edited.id });

      const { task: legacy } = yield* schedules.upsert(input);
      yield* sql`UPDATE scheduled_tasks SET created_by = 'user' WHERE task_id = ${legacy.id}`;
      expect((yield* schedules.list()).tasks.find((task) => task.id === legacy.id)?.createdBy).toBe(
        "agent",
      );
      yield* schedules.runNow({ id: legacy.id });
      expect(dispatched).toEqual(["agent", "user", "agent", "agent", "agent", "agent"]);
      expect(deliveryAuthors).toEqual(dispatched);

      const newProject = ProjectId.make("moved-schedule-project");
      yield* schedules.setEnabled({ id: edited.id, enabled: false });
      yield* schedules
        .setEnabled({ id: edited.id, enabled: true })
        .pipe(Effect.provideService(VerifiedInputAuthor, "user"));
      yield* schedules.moveThreadTasks({ threadIds: [threadId], projectId });
      expect((yield* schedules.list()).tasks.find((task) => task.id === edited.id)).toMatchObject({
        projectId,
        createdBy: "agent",
      });
      yield* schedules
        .moveThreadTasks({ threadIds: [threadId], projectId })
        .pipe(Effect.provideService(VerifiedInputAuthor, "user"));
      expect((yield* schedules.list()).tasks.find((task) => task.id === edited.id)?.createdBy).toBe(
        "user",
      );
      yield* schedules.moveThreadTasks({ threadIds: [threadId], projectId: newProject });
      const moved = (yield* schedules.list()).tasks.find((task) => task.id === edited.id);
      expect(moved).toMatchObject({ projectId: newProject, createdBy: "agent" });
      yield* schedules
        .runNow({ id: edited.id })
        .pipe(Effect.provideService(VerifiedInputAuthor, "user"));
      expect(dispatched.at(-1)).toBe("agent");
      expect(deliveryAuthors.at(-1)).toBe("agent");

      yield* schedules
        .moveThreadTasks({ threadIds: [threadId], projectId })
        .pipe(Effect.provideService(VerifiedInputAuthor, "user"));
      expect((yield* schedules.list()).tasks.find((task) => task.id === edited.id)).toMatchObject({
        projectId,
        createdBy: "user",
      });
    }).pipe(Effect.provide(Schedules.layer.pipe(Layer.provide(fixtures))));
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);
