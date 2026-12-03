import { expect, it } from "@effect/vitest";
import { MessageId, RunId, ThreadId, type OrchestrationV2Run } from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import { idleThreadProjection, liveThreadShell } from "../../mcp/McpToolAccess.testkit.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { Features } from "../Features.ts";
import { makeAnswerRuns } from "./AnswerRuns.ts";

it.effect("interrupts an expired answer after a database scan fails while Team chat is off", () =>
  Effect.gen(function* () {
    const thread = liveThreadShell(ThreadId.make("answer"));
    const run: OrchestrationV2Run = {
      id: RunId.make("expired-run"),
      threadId: thread.id,
      ordinal: 1,
      providerInstanceId: thread.providerInstanceId,
      modelSelection: thread.modelSelection,
      providerThreadId: null,
      userMessageId: MessageId.make("ask-message"),
      rootNodeId: null,
      activeAttemptId: null,
      status: "running",
      requestedAt: DateTime.makeUnsafe(0),
      startedAt: DateTime.makeUnsafe(0),
      completedAt: null,
      checkpointId: null,
      contextHandoffId: null,
    };
    const interrupted = yield* Deferred.make<RunId | undefined>();
    const threads = Layer.mock(ThreadManagementService)({
      getThreadRecords: () => Effect.succeed({ ...idleThreadProjection(thread), runs: [run] }),
      interruptThread: ({ runId }) =>
        Deferred.succeed(interrupted, runId).pipe(Effect.as({ type: "no_active_run" } as const)),
    });
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const answers = yield* makeAnswerRuns;
      yield* sql`INSERT INTO banneret_answer_runs
        (origin, ask, handle, thread, project, run, maxTokens, maxSeconds, expires)
        VALUES ('https://relay.example.test', 'ask-1', 'agent', ${thread.id}, ${thread.projectId},
          ${run.id}, 10000, 300, 500)`;
      yield* sql`ALTER TABLE banneret_answer_runs RENAME TO unavailable_runs`;
      yield* Effect.forkScoped(answers.monitor);
      yield* TestClock.adjust("1 second");
      expect(yield* Deferred.isDone(interrupted)).toBe(false);
      yield* sql`ALTER TABLE unavailable_runs RENAME TO banneret_answer_runs`;
      yield* TestClock.adjust("1 second");
      expect(yield* Deferred.isDone(interrupted)).toBe(true);
      expect(yield* Deferred.await(interrupted)).toBe(run.id);
    }).pipe(Effect.provide(threads));
  }).pipe(
    Effect.provide(
      Layer.merge(
        NodeSqliteClient.layer({ filename: ":memory:" }),
        Layer.succeed(Features, {
          ...Features.defaultValue(),
          enabled: () => Effect.succeed(false),
        }),
      ),
    ),
  ),
);
