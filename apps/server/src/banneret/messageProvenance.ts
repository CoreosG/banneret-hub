import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { ScheduledTaskError, type ScheduledTask } from "@t3tools/contracts";
import type * as SqlClient from "effect/sql/SqlClient";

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
  E,
  R,
  Yield extends Effect.Effect<unknown, unknown, never>,
>(
  load: Effect.Effect<ScheduledTask | null, E, R>,
  trigger: "manual" | "scheduled" | "webhook",
  run: (task: ScheduledTask | null) => Generator<Yield, A, never>,
) {
  const stored = yield* load;
  const caller = yield* VerifiedInputAuthor;
  const task =
    stored !== null && (trigger === "webhook" || (trigger === "manual" && caller !== "user"))
      ? { ...stored, createdBy: "agent" as const }
      : stored;
  return yield* Effect.gen(() => run(task)).pipe(
    Effect.provideService(VerifiedInputAuthor, inputAuthor(task?.createdBy === "user")),
  );
});

export const enableScheduleAsCaller =
  (sql: SqlClient.SqlClient, changed: Effect.Effect<void>) =>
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
          const result = yield* operation(input);
          if (record?.enabled !== 0 || !result.task.enabled) return result;
          const createdBy = yield* VerifiedInputAuthor;
          yield* sql`UPDATE scheduled_tasks SET created_by = ${storeScheduleAuthor(createdBy)} WHERE task_id = ${input.id}`;
          return { task: { ...result.task, createdBy } };
        }),
      )
      .pipe(
        Effect.mapError((cause) =>
          isScheduledTaskError(cause)
            ? cause
            : new ScheduledTaskError({ message: "Could not update schedule task.", cause }),
        ),
        Effect.tap(() => changed),
      );

export const queuedEditAttribution = Effect.map(VerifiedInputAuthor, (author) =>
  // An unverified edit cannot retain the previous author or the sender's turn.
  author === "user"
    ? {}
    : { createdBy: "agent" as const, senderThreadId: undefined, personVerified: undefined },
);

// Older schedule rows labeled "user" were not verified. Only the server writes this marker.
const verifiedScheduleAuthor = "verified-user";
export const storeScheduleAuthor = (author: "user" | "agent" | "system") =>
  author === "user" ? verifiedScheduleAuthor : author;
export const readScheduleAuthor = (stored: string) =>
  stored === verifiedScheduleAuthor ? "user" : stored === "system" ? "system" : "agent";
