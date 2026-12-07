import type { ScheduledTaskId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { installWorkProjectionRevisions } from "./workProjectionRevisions.ts";

export type ScheduleDispatch = {
  readonly id: ScheduledTaskId;
  readonly revision: number | null;
};

export const DispatchSchedule = Context.Reference<ScheduleDispatch | null>(
  "Banneret/DispatchSchedule",
  {
    defaultValue: () => null,
  },
);

export const createScheduleRevisions = (sql: SqlClient.SqlClient) =>
  sql`CREATE TABLE IF NOT EXISTS banneret_schedule_work_authority (
    revision INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id TEXT NOT NULL UNIQUE,
    thread_id TEXT,
    thread_revision INTEGER NOT NULL,
    authorized_revision INTEGER
  )`;

export const installScheduleRevisions = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* installWorkProjectionRevisions;
  yield* sql
    .withTransaction(
      Effect.gen(function* () {
        yield* createScheduleRevisions(sql);
        const save = sql`INSERT INTO banneret_schedule_work_authority (task_id, thread_id, thread_revision)
      VALUES (NEW.task_id, NEW.thread_id,
        COALESCE((SELECT revision FROM banneret_thread_work_epochs WHERE thread_id = NEW.thread_id), 0))
      ON CONFLICT (task_id) DO UPDATE SET revision = excluded.revision,
        thread_id = excluded.thread_id, thread_revision = excluded.thread_revision`;
        yield* sql`CREATE TRIGGER IF NOT EXISTS banneret_schedule_work_insert
      AFTER INSERT ON scheduled_tasks BEGIN ${save}; END`;
        const bookkeeping = new Set([
          "updated_at",
          "next_run_at",
          "last_run_at",
          "last_run_status",
          "last_run_error",
          "last_run_webhook_delivery_id",
          "run_count",
          "pending_outcome_thread_id",
          "pending_outcome_message_id",
        ]);
        const columns = yield* sql<{ name: string }>`PRAGMA table_info(scheduled_tasks)`;
        const workColumns = columns
          .filter(({ name }) => !bookkeeping.has(name))
          .map(({ name }) => `"${name.replaceAll('"', '""')}"`)
          .join(", ");
        yield* sql`CREATE TRIGGER IF NOT EXISTS banneret_schedule_work_update
      AFTER UPDATE OF ${sql.unsafe(workColumns)} ON scheduled_tasks BEGIN ${save}; END`;
        yield* sql`CREATE TRIGGER IF NOT EXISTS banneret_schedule_work_delete
      AFTER DELETE ON scheduled_tasks BEGIN
        DELETE FROM banneret_schedule_work_authority WHERE task_id = OLD.task_id;
      END`;
      }),
    )
    .pipe(Effect.orDie);
});

/** Called in the same transaction as the verified foreground save. */
export const authorizeScheduleRevision = (sql: SqlClient.SqlClient, taskId: ScheduledTaskId) =>
  sql`UPDATE banneret_schedule_work_authority SET authorized_revision = revision
    WHERE task_id = ${taskId}`;
