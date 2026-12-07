import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/** Projection writes are the common boundary for dispatcher, recovery, imports, and direct updates. */
export const installWorkProjectionRevisions = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql
    .withTransaction(
      Effect.gen(function* () {
        yield* sql`CREATE TABLE IF NOT EXISTS banneret_thread_work_epochs (
      thread_id TEXT PRIMARY KEY NOT NULL, revision INTEGER NOT NULL
    )`;
        yield* sql`CREATE TABLE IF NOT EXISTS banneret_run_work_epochs (
      run_id TEXT PRIMARY KEY NOT NULL, revision INTEGER NOT NULL
    )`;
        // These fields describe display, visits, or the provider session bound during execution.
        const threadPlan = (
          side: "OLD" | "NEW",
        ) => sql`json_remove(${sql.unsafe(`${side}.payload_json`)},
      '$.updatedAt', '$.lastVisitedAt', '$.opens', '$.title', '$.titleRenamed',
      '$.titleRegeneration', '$.lastTitleRegeneration', '$.activeProviderThreadId',
      '$.linkedPullRequest', '$.pullRequests', '$.branchPullRequest', '$.issues',
      '$.pinnedAt', '$.pinOrderKey', '$.activeOrderKey', '$.tags')`;
        yield* sql`CREATE TRIGGER IF NOT EXISTS banneret_thread_work_updated
      AFTER UPDATE ON orchestration_v2_projection_threads
      WHEN OLD.project_id IS NOT NEW.project_id OR OLD.provider_instance_id IS NOT NEW.provider_instance_id
        OR OLD.default_provider IS NOT NEW.default_provider
        OR OLD.runtime_mode IS NOT NEW.runtime_mode OR OLD.interaction_mode IS NOT NEW.interaction_mode
        OR ${threadPlan("OLD")} IS NOT ${threadPlan("NEW")}
      BEGIN
        INSERT INTO banneret_thread_work_epochs (thread_id, revision) VALUES (NEW.thread_id, 1)
          ON CONFLICT (thread_id) DO UPDATE SET revision = revision + 1;
      END`;
        yield* sql`CREATE TRIGGER IF NOT EXISTS banneret_thread_work_inserted
      AFTER INSERT ON orchestration_v2_projection_threads BEGIN
        INSERT INTO banneret_thread_work_epochs (thread_id, revision) VALUES (NEW.thread_id, 1)
          ON CONFLICT (thread_id) DO UPDATE SET revision = revision + 1;
      END`;
        yield* sql`CREATE TRIGGER IF NOT EXISTS banneret_thread_work_deleted
      AFTER DELETE ON orchestration_v2_projection_threads BEGIN
        INSERT INTO banneret_thread_work_epochs (thread_id, revision) VALUES (OLD.thread_id, 1)
          ON CONFLICT (thread_id) DO UPDATE SET revision = revision + 1;
      END`;
        const runPlan = (
          side: "OLD" | "NEW",
        ) => sql`json_remove(${sql.unsafe(`${side}.payload_json`)},
      '$.status', '$.startedAt', '$.completedAt', '$.workStartedAt', '$.output',
      '$.ordinal', '$.providerThreadId', '$.rootNodeId', '$.activeAttemptId', '$.checkpointId',
      '$.contextHandoffId', '$.restartCancelledBackgroundWork', '$.delegatedCompletion', '$.queuePosition')`;
        yield* sql`CREATE TRIGGER IF NOT EXISTS banneret_run_work_updated
      AFTER UPDATE ON orchestration_v2_projection_runs
      WHEN OLD.thread_id IS NOT NEW.thread_id OR OLD.provider_instance_id IS NOT NEW.provider_instance_id
        OR OLD.requested_at IS NOT NEW.requested_at
        OR ${runPlan("OLD")} IS NOT ${runPlan("NEW")}
        OR (json_extract(OLD.payload_json, '$.queuePosition') IS NOT json_extract(NEW.payload_json, '$.queuePosition')
          AND NOT (OLD.status = 'queued' AND NEW.status = 'starting'
            AND json_extract(NEW.payload_json, '$.queuePosition') IS NULL))
      BEGIN
        INSERT INTO banneret_run_work_epochs (run_id, revision) VALUES (NEW.run_id, 1)
          ON CONFLICT (run_id) DO UPDATE SET revision = revision + 1;
      END`;
        yield* sql`CREATE TRIGGER IF NOT EXISTS banneret_run_work_inserted
      AFTER INSERT ON orchestration_v2_projection_runs BEGIN
        INSERT INTO banneret_run_work_epochs (run_id, revision) VALUES (NEW.run_id, 1)
          ON CONFLICT (run_id) DO UPDATE SET revision = revision + 1;
      END`;
        yield* sql`CREATE TRIGGER IF NOT EXISTS banneret_run_work_deleted
      AFTER DELETE ON orchestration_v2_projection_runs BEGIN
        INSERT INTO banneret_run_work_epochs (run_id, revision) VALUES (OLD.run_id, 1)
          ON CONFLICT (run_id) DO UPDATE SET revision = revision + 1;
      END`;
        yield* sql`CREATE TRIGGER IF NOT EXISTS banneret_run_prompt_inserted
      AFTER INSERT ON orchestration_v2_projection_messages
      WHEN NEW.run_id IS NOT NULL AND NEW.role = 'user' BEGIN
        INSERT INTO banneret_run_work_epochs (run_id, revision) VALUES (NEW.run_id, 1)
          ON CONFLICT (run_id) DO UPDATE SET revision = revision + 1;
      END`;
        yield* sql`CREATE TRIGGER IF NOT EXISTS banneret_run_prompt_updated
      AFTER UPDATE ON orchestration_v2_projection_messages
      WHEN NEW.run_id IS NOT NULL AND NEW.role = 'user'
        AND (NEW.run_id IS NOT OLD.run_id OR
          json_remove(NEW.payload_json, '$.updatedAt', '$.streaming') IS NOT
          json_remove(OLD.payload_json, '$.updatedAt', '$.streaming'))
      BEGIN
        INSERT INTO banneret_run_work_epochs (run_id, revision) VALUES (NEW.run_id, 1)
          ON CONFLICT (run_id) DO UPDATE SET revision = revision + 1;
      END`;
        yield* sql`CREATE TRIGGER IF NOT EXISTS banneret_run_prompt_detached
      AFTER UPDATE ON orchestration_v2_projection_messages
      WHEN OLD.run_id IS NOT NULL AND OLD.role = 'user'
        AND (NEW.run_id IS NOT OLD.run_id OR NEW.role IS NOT OLD.role) BEGIN
        INSERT INTO banneret_run_work_epochs (run_id, revision) VALUES (OLD.run_id, 1)
          ON CONFLICT (run_id) DO UPDATE SET revision = revision + 1;
      END`;
        yield* sql`CREATE TRIGGER IF NOT EXISTS banneret_run_prompt_deleted
      AFTER DELETE ON orchestration_v2_projection_messages
      WHEN OLD.run_id IS NOT NULL AND OLD.role = 'user' BEGIN
        INSERT INTO banneret_run_work_epochs (run_id, revision) VALUES (OLD.run_id, 1)
          ON CONFLICT (run_id) DO UPDATE SET revision = revision + 1;
      END`;
      }),
    )
    .pipe(Effect.orDie);
});
