import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2ServerCommand,
  RunId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import { readScheduleAuthor, VerifiedInputAuthor } from "./messageProvenance.ts";

const authority = Symbol("Banneret work authority");
type Author = "opening" | "user" | "agent";
type Change = { readonly threadId: ThreadId; readonly runId?: RunId; readonly author: Author };
const QueueActivation = Context.Reference<ThreadId | null>("Banneret/QueueActivation", {
  defaultValue: () => null,
});

export const withQueueActivation =
  (command: OrchestrationV2ServerCommand) =>
  <A, E, R>(dispatch: Effect.Effect<A, E, R>) =>
    command.type === "queue.resume" || command.type === "queued-run.start"
      ? dispatch.pipe(Effect.provideService(QueueActivation, command.threadId))
      : dispatch;

export const openWorkAuthority = Effect.fn("Banneret.openWorkAuthority")(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS banneret_work_authority (
    revision INTEGER PRIMARY KEY AUTOINCREMENT,
    thread_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    author TEXT NOT NULL CHECK (author IN ('opening', 'user', 'agent')),
    UNIQUE (thread_id, run_id)
  )`.pipe(Effect.orDie);
  return {
    record: Effect.fn("Banneret.recordWorkAuthority")(function* (
      events: ReadonlyArray<OrchestrationV2DomainEvent>,
    ) {
      const activation = yield* QueueActivation;
      const actor = yield* VerifiedInputAuthor;
      for (const event of events) {
        if (event.type === "thread.deleted") {
          yield* sql`DELETE FROM banneret_work_authority WHERE thread_id = ${event.threadId}`;
          continue;
        }
        let change = (event as { readonly [authority]?: Change })[authority];
        // A command receipt can survive a restart before the resumed run starts.
        if (
          event.threadId === activation &&
          event.type === "run.updated" &&
          event.payload.status === "starting"
        ) {
          change = { threadId: event.threadId, runId: event.payload.id, author: actor };
        }
        if (!change) continue;
        yield* sql`INSERT INTO banneret_work_authority (thread_id, run_id, author)
          VALUES (${change.threadId}, ${change.runId ?? ""}, ${change.author})
          ON CONFLICT (thread_id, run_id) DO UPDATE SET
            revision = excluded.revision, author = excluded.author`;
      }
    }),
  };
});

export const effectiveWorkAuthor = Effect.fn("Banneret.effectiveWorkAuthor")(function* (
  threadId: ThreadId,
  runId: RunId,
) {
  const sql = yield* Effect.serviceOption(SqlClient.SqlClient);
  if (Option.isNone(sql)) return "opening" as const;
  const client = sql.value;
  const [row] = yield* client<{ author: Author }>`SELECT author FROM banneret_work_authority
    WHERE thread_id = ${threadId} AND run_id IN (${runId}, '') ORDER BY revision DESC LIMIT 1`;
  return row?.author ?? "opening";
});

export const scheduleStillAuthorized = Effect.fn("Banneret.scheduleStillAuthorized")(function* (
  id: ScheduledTaskId,
) {
  const optional = yield* Effect.serviceOption(SqlClient.SqlClient);
  if (Option.isNone(optional)) return false;
  const sql = optional.value;
  const [row] = yield* sql<{
    readonly created_by: string;
  }>`SELECT created_by FROM scheduled_tasks WHERE task_id = ${id}`;
  return row !== undefined && readScheduleAuthor(row.created_by) === "user";
});

const changesThreadWork = (command: OrchestrationV2ServerCommand) => {
  switch (command.type) {
    case "thread.project.adopt-folder":
    case "thread.workspace.move":
    case "thread.model-selection.set":
    case "thread.runtime-mode.set":
    case "thread.interaction-mode.set":
    case "thread.handoff.update":
    case "thread.unarchive":
    case "thread.unsettle":
      return true;
    case "thread.metadata.update":
      return command.worktreePath !== undefined || command.branch !== undefined;
    default:
      return false;
  }
};

const changesRunWork = (command: OrchestrationV2ServerCommand) => {
  switch (command.type) {
    case "queue.resume":
    case "queued-run.start":
    case "queued-run.reorder":
    case "queued-run.edit":
    case "prepared-run.retry":
    case "runtime-request.respond":
    case "run.interrupt":
    case "thread.stop":
      return true;
    default:
      return false;
  }
};

/** A transient stamp travels with the proposed event until its database transaction commits. */
export const stampWorkAuthority = Effect.fn("Banneret.stampWorkAuthority")(function* <
  Event extends object,
>(command: OrchestrationV2ServerCommand, event: Event) {
  const change = (threadId: ThreadId, runId: RunId | null | undefined, author: Author): Event => ({
    ...event,
    [authority]: { threadId, ...(runId != null && { runId }), author } satisfies Change,
  });
  const domain = event as Partial<OrchestrationV2DomainEvent>;
  const { threadId } = domain;
  if (!threadId) return event;
  if (domain.type === "run.created" && domain.payload) {
    const resumed =
      domain.payload.manualContinuationOfRunId !== undefined ||
      domain.payload.restartContinuationOfRunId !== undefined ||
      domain.payload.usageLimitContinuationOfRunId !== undefined;
    const author = resumed ? yield* VerifiedInputAuthor : "opening";
    return change(threadId, domain.payload.id, author);
  }
  if (
    domain.type === "run.updated" &&
    domain.payload &&
    (changesRunWork(command) ||
      (command.type === "message.dispatch" && domain.payload.queueHeld === false))
  )
    return change(threadId, domain.payload.id, yield* VerifiedInputAuthor);
  if (
    domain.type === "runtime-request.updated" &&
    command.type === "runtime-request.respond" &&
    domain.runId
  )
    return change(threadId, domain.runId, yield* VerifiedInputAuthor);
  if (
    domain.type === "turn-item.updated" &&
    domain.payload?.type === "user_message" &&
    domain.runId &&
    (domain.payload.inputIntent === "steer" ||
      domain.payload.inputIntent === "promoted_queued_to_steer")
  )
    return change(threadId, domain.runId, yield* VerifiedInputAuthor);
  if (domain.type === "message.updated" && domain.runId && command.type === "queued-run.edit")
    return change(threadId, domain.runId, yield* VerifiedInputAuthor);
  if (
    changesThreadWork(command) &&
    domain.type?.startsWith("thread.") &&
    "threadId" in command &&
    domain.threadId === command.threadId
  )
    return change(threadId, null, yield* VerifiedInputAuthor);
  return event;
});
