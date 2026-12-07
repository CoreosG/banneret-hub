import type { ScheduledTaskId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export const DispatchSchedule = Context.Reference<{
  readonly id: ScheduledTaskId;
  readonly revision: number | null;
} | null>("Banneret/DispatchSchedule", { defaultValue: () => null });

export const createScheduleRevisions = (sql: SqlClient.SqlClient) =>
  sql`CREATE TABLE IF NOT EXISTS banneret_schedule_revisions (
    revision INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL UNIQUE
  )`;

export const installScheduleRevisions = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql
    .withTransaction(
      Effect.gen(function* () {
        yield* createScheduleRevisions(sql);
        yield* sql`CREATE TRIGGER IF NOT EXISTS banneret_schedule_revision_insert
      AFTER INSERT ON scheduled_tasks BEGIN
        INSERT INTO banneret_schedule_revisions (task_id) VALUES (NEW.task_id)
          ON CONFLICT (task_id) DO UPDATE SET revision = excluded.revision;
      END`;
        // Run counters, cursors, and completion times do not reauthorize scheduled work.
        yield* sql`CREATE TRIGGER IF NOT EXISTS banneret_schedule_revision_update
      AFTER UPDATE OF created_by, enabled, project_id, thread_id ON scheduled_tasks BEGIN
        INSERT INTO banneret_schedule_revisions (task_id) VALUES (NEW.task_id)
          ON CONFLICT (task_id) DO UPDATE SET revision = excluded.revision;
      END`;
        yield* sql`CREATE TRIGGER IF NOT EXISTS banneret_schedule_revision_delete
      AFTER DELETE ON scheduled_tasks BEGIN
        DELETE FROM banneret_schedule_revisions WHERE task_id = OLD.task_id;
      END`;
      }),
    )
    .pipe(Effect.orDie);
});
