import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { ScheduledTaskError, type ScheduledTask, type ScheduledTaskId } from "@t3tools/contracts";
import type * as SqlClient from "effect/sql/SqlClient";
import { DispatchSchedule } from "./scheduleRevision.ts";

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
  run: (
    findTask: (id: ScheduledTaskId) => Effect.Effect<ScheduledTask | null>,
  ) => Generator<Yield, A, never>,
) {
  const { stored, schedule } = yield* sql
    .withTransaction(
      Effect.gen(function* () {
        const stored = yield* load;
        if (!stored) return { stored, schedule: null };
        const [row] = yield* sql<{
          revision: number;
        }>`SELECT revision FROM banneret_schedule_revisions WHERE task_id = ${stored.id}`;
        return { stored, schedule: { id: stored.id, revision: row?.revision ?? null } };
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
  return yield* Effect.gen(() => run((id) => Effect.succeed(task?.id === id ? task : null))).pipe(
    Effect.provideService(VerifiedInputAuthor, inputAuthor(task?.createdBy === "user")),
    Effect.provideService(DispatchSchedule, schedule),
  );
});

export const enableScheduleAsCaller =
  (sql: SqlClient.SqlClient) =>
  <I extends { readonly id: string; readonly enabled: boolean }, R>(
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
          return yield* operation(input);
        }),
      )
      .pipe(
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
