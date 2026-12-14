import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  ScheduledTaskError,
  type ProjectId,
  type ScheduledTask,
  type ScheduledTaskId,
  type ThreadId,
} from "@t3tools/contracts";
import type * as SqlClient from "effect/sql/SqlClient";
import { authorizeScheduleRevision, DispatchSchedule } from "./scheduleRevision.ts";

const isScheduledTaskError = Schema.is(ScheduledTaskError);

export const VerifiedInputAuthor = Context.Reference<"user" | "agent">(
  "banneret/VerifiedInputAuthor",
  { defaultValue: () => "agent" },
);

export const inputAuthor = (person: boolean) => (person ? ("user" as const) : ("agent" as const));

export const verifiedMessageAttribution = Effect.map(VerifiedInputAuthor, (createdBy) => ({
  createdBy,
  creationSource: "server" as const,
}));

export const runSchedule = Effect.fn("BanneretProvenance.runSchedule")(function* <
  A,
  R,
  Yield extends Effect.Effect<unknown, unknown, never>,
>(
  sql: SqlClient.SqlClient,
  load: Effect.Effect<ScheduledTask | null, ScheduledTaskError, R>,
  trigger: "manual" | "scheduled" | "webhook",
  run: (task: ScheduledTask | null) => Generator<Yield, A, never>,
) {
  const { stored, schedule } = yield* sql
    .withTransaction(
      Effect.gen(function* () {
        const stored = yield* load;
        if (!stored) return { stored, schedule: null };
        const [row] = yield* sql<{ revision: number; bound_valid: number }>`
          SELECT s.revision, (s.authorized_revision = s.revision
            AND (s.thread_id IS NULL OR s.thread_revision = COALESCE(t.revision, 0))) AS bound_valid
          FROM banneret_schedule_work_authority s
          LEFT JOIN banneret_thread_work_epochs t ON t.thread_id = s.thread_id
          WHERE s.task_id = ${stored.id}`;
        return {
          stored: row?.bound_valid === 1 ? stored : { ...stored, createdBy: "agent" as const },
          schedule: { id: stored.id, revision: row?.revision ?? null },
        };
      }),
    )
    .pipe(
      Effect.mapError((cause) =>
        isScheduledTaskError(cause)
          ? cause
          : new ScheduledTaskError({ message: "Could not read the schedule revision.", cause }),
      ),
    );
  const caller = yield* VerifiedInputAuthor;
  const task =
    stored !== null && (trigger === "webhook" || (trigger === "manual" && caller !== "user"))
      ? { ...stored, createdBy: "agent" as const }
      : stored;
  return yield* Effect.gen(() => run(task)).pipe(
    Effect.provideService(VerifiedInputAuthor, inputAuthor(task?.createdBy === "user")),
    Effect.provideService(DispatchSchedule, schedule),
  );
});

// The list stream re-reads on its own reader connection, so notify only after the commit.
export const enableScheduleAsCaller =
  (sql: SqlClient.SqlClient, notifyChanged: Effect.Effect<void>) =>
  <I extends { readonly id: ScheduledTaskId; readonly enabled: boolean }, R>(
    operation: (input: I) => Effect.Effect<{ task: ScheduledTask }, ScheduledTaskError, R>,
  ) =>
  (input: I) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          const record = input.enabled
            ? (yield* sql<{
                enabled: number;
              }>`SELECT enabled FROM scheduled_tasks WHERE task_id = ${input.id}`)[0]
            : undefined;
          if (record?.enabled === 0) {
            const createdBy = yield* VerifiedInputAuthor;
            yield* sql`UPDATE scheduled_tasks SET created_by = ${storeScheduleAuthor(createdBy)} WHERE task_id = ${input.id}`;
          }
          const result = yield* operation(input);
          if (record?.enabled === 0 && result.task.createdBy === "user")
            yield* authorizeScheduleRevision(sql, result.task.id);
          return result;
        }),
      )
      .pipe(
        Effect.tap(() => notifyChanged),
        Effect.mapError((cause) =>
          isScheduledTaskError(cause)
            ? cause
            : new ScheduledTaskError({ message: "Could not update schedule task.", cause }),
        ),
      );

export const queuedEditAttribution = Effect.map(VerifiedInputAuthor, (author) =>
  // An unverified edit cannot retain the previous author or the sender's turn.
  author === "user"
    ? { createdBy: "user" as const, personVerified: true as const }
    : { createdBy: "agent" as const, senderThreadId: undefined, personVerified: undefined },
);

// Older schedule rows labeled "user" were not verified. Only the server writes this marker.
const verifiedScheduleAuthor = "verified-user";
export const storeScheduleAuthor = (author: "user" | "agent" | "system") =>
  author === "user" ? verifiedScheduleAuthor : author;
export const readScheduleAuthor = (stored: string) =>
  stored === verifiedScheduleAuthor ? "user" : stored === "system" ? "system" : "agent";

export const moveSchedulesAsCaller =
  (sql: SqlClient.SqlClient, notifyChanged: Effect.Effect<void>) =>
  <I extends { readonly threadIds: ReadonlyArray<ThreadId>; readonly projectId: ProjectId }, R>(
    move: (input: I) => Effect.Effect<void, ScheduledTaskError, R>,
  ) =>
  (input: I) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          if (input.threadIds.length === 0) return false;
          const author = yield* VerifiedInputAuthor;
          const affected = yield* sql<{ project_id: ProjectId; task_id: ScheduledTaskId }>`
        UPDATE scheduled_tasks SET created_by = ${storeScheduleAuthor(author)}
        WHERE thread_id IN ${sql.in(input.threadIds)} RETURNING project_id, task_id`;
          yield* move(input);
          if (author === "user")
            for (const { task_id } of affected) yield* authorizeScheduleRevision(sql, task_id);
          return affected.some((row) => row.project_id === input.projectId);
        }),
      )
      .pipe(
        Effect.tap((sameProject) => (sameProject ? notifyChanged : Effect.void)),
        Effect.asVoid,
        Effect.mapError((cause) =>
          isScheduledTaskError(cause)
            ? cause
            : new ScheduledTaskError({ message: "Could not move schedule tasks.", cause }),
        ),
      );

export const saveScheduleAsCaller =
  (sql: SqlClient.SqlClient, notifyChanged: Effect.Effect<void>) =>
  <I extends ReadonlyArray<unknown>, A extends { task: ScheduledTask }, R>(
    save: (...args: I) => Effect.Effect<A, ScheduledTaskError, R>,
    replay: (...args: I) => Effect.Effect<A | null, ScheduledTaskError, R>,
  ) =>
  (...args: I) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          // Check before writing either the task or its author, in the same transaction.
          const previous = yield* replay(...args);
          if (previous !== null) return previous;
          const result = yield* save(...args);
          const createdBy = yield* VerifiedInputAuthor;
          yield* sql`UPDATE scheduled_tasks SET created_by = ${storeScheduleAuthor(createdBy)}
            WHERE task_id = ${result.task.id}`;
          if (createdBy === "user") yield* authorizeScheduleRevision(sql, result.task.id);
          return { ...result, task: { ...result.task, createdBy } };
        }),
      )
      .pipe(
        Effect.tap(() => notifyChanged),
        Effect.mapError((cause) =>
          isScheduledTaskError(cause)
            ? cause
            : new ScheduledTaskError({ message: "Could not save schedule provenance.", cause }),
        ),
      );
