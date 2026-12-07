import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2ServerCommand,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";
import { VerifiedInputAuthor } from "./messageProvenance.ts";
import {
  createScheduleRevisions,
  DispatchSchedule,
  type ScheduleDispatch,
} from "./scheduleRevision.ts";
import { installWorkProjectionRevisions } from "./workProjectionRevisions.ts";

const stamp = Symbol("Banneret work revision");
type Actor = "user" | "agent";
type Change = {
  readonly runId: RunId;
  readonly threadId: ThreadId;
  readonly actor: Actor;
  readonly schedule: ScheduleDispatch | null;
};

// Projection writes invalidate by default. These foreground operations may also grant a
// new authorization. Lifecycle and recovery commands may never grant one.
const personActions: ReadonlySet<string> = new Set([
  "thread.create",
  "message.dispatch",
  "runtime-request.respond",
  "queue.resume",
  "queued-run.start",
  "queued-run.edit",
  "queued-run.reorder",
  "queued-message.promote-to-steer",
  "provider.switch",
]);
const PendingAuthority = Context.Reference<Ref.Ref<ReadonlyArray<Change>> | null>(
  "Banneret/PendingWorkAuthority",
  {
    defaultValue: () => null,
  },
);

export const openWorkAuthority = Effect.fn("Banneret.openWorkAuthority")(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* installWorkProjectionRevisions;
  yield* createScheduleRevisions(sql).pipe(Effect.orDie);
  yield* sql`CREATE TABLE IF NOT EXISTS banneret_run_work_authority (
    run_id TEXT PRIMARY KEY NOT NULL,
    thread_id TEXT NOT NULL,
    revision INTEGER NOT NULL,
    thread_revision INTEGER NOT NULL,
    actor TEXT NOT NULL,
    person_verified INTEGER NOT NULL,
    schedule_id TEXT,
    schedule_revision INTEGER
  )`.pipe(Effect.orDie);

  const commit = Effect.fn("Banneret.commitWorkAuthority")(function* (
    changes: ReadonlyArray<Change>,
  ) {
    for (const change of new Map(changes.map((item) => [item.runId, item])).values()) {
      const [run] = yield* sql<{
        revision: number;
      }>`INSERT INTO banneret_run_work_epochs (run_id, revision)
        VALUES (${change.runId}, 1) ON CONFLICT (run_id) DO UPDATE SET revision = revision + 1
        RETURNING revision`;
      yield* sql`INSERT INTO banneret_run_work_authority
        (run_id, thread_id, revision, thread_revision, actor, person_verified, schedule_id, schedule_revision)
        VALUES (${change.runId}, ${change.threadId}, ${run!.revision},
          COALESCE((SELECT revision FROM banneret_thread_work_epochs WHERE thread_id = ${change.threadId}), 0),
          ${change.actor}, ${change.actor === "user" ? 1 : 0}, ${change.schedule?.id ?? null}, ${change.schedule?.revision ?? null})
        ON CONFLICT (run_id) DO UPDATE SET
          thread_id = excluded.thread_id, revision = excluded.revision, thread_revision = excluded.thread_revision,
          actor = excluded.actor, person_verified = excluded.person_verified, schedule_id = excluded.schedule_id,
          schedule_revision = excluded.schedule_revision`;
    }
  });
  return {
    transaction: Effect.fn("Banneret.workAuthority.transaction")(function* <A, E, R>(
      operation: Effect.Effect<A, E, R>,
    ) {
      const pending = yield* Ref.make<ReadonlyArray<Change>>([]);
      const result = yield* operation.pipe(Effect.provideService(PendingAuthority, pending));
      yield* commit(yield* Ref.get(pending));
      return result;
    }),
    record: Effect.fn("Banneret.recordWorkAuthority")(function* (
      events: ReadonlyArray<OrchestrationV2DomainEvent>,
    ) {
      const changes = events.flatMap((event) => {
        const change = (event as { readonly [stamp]?: Change })[stamp];
        return change ? [change] : [];
      });
      const pending = yield* PendingAuthority;
      if (pending) yield* Ref.update(pending, (recorded) => [...recorded, ...changes]);
      else yield* commit(changes);
    }),
  };
});

export const currentWorkAuthority = Effect.fn("Banneret.currentWorkAuthority")(function* (
  threadId: ThreadId,
  runId: RunId,
) {
  const database = yield* Effect.serviceOption(SqlClient.SqlClient);
  if (Option.isNone(database)) return undefined;
  const sql = database.value;
  const [authority] = yield* sql<{ revision: number; actor: Actor; person_verified: number }>`
    SELECT r.revision + COALESCE(t.revision, 0) AS revision, COALESCE(w.actor, 'agent') AS actor,
      CASE WHEN w.person_verified = 1 AND w.revision = r.revision
        AND w.thread_revision = COALESCE(t.revision, 0)
        AND (w.schedule_id IS NULL OR (w.schedule_revision = s.revision AND s.authorized_revision = s.revision AND
          (s.thread_id IS NULL OR s.thread_revision = COALESCE(t.revision, 0))))
        THEN 1 ELSE 0 END AS person_verified
    FROM banneret_run_work_epochs r
    LEFT JOIN banneret_run_work_authority w ON w.run_id = r.run_id AND w.thread_id = ${threadId}
    LEFT JOIN banneret_thread_work_epochs t ON t.thread_id = ${threadId}
    LEFT JOIN banneret_schedule_work_authority s ON s.task_id = w.schedule_id
    WHERE r.run_id = ${runId}`;
  return (
    authority && {
      runId,
      actor: authority.person_verified === 1 ? authority.actor : ("agent" as const),
      personVerified: authority.person_verified === 1,
      revision: authority.revision,
    }
  );
});

export const effectiveWorkAuthor = (threadId: ThreadId, runId: RunId) =>
  currentWorkAuthority(threadId, runId).pipe(
    Effect.map((authority): Actor => (authority?.personVerified ? "user" : "agent")),
  );

/** Only an explicit run event can grant authority. A thread-level write invalidates via its store epoch. */
export const stampWorkAuthority = Effect.fn("Banneret.stampWorkAuthority")(function* <
  Event extends object,
>(command: OrchestrationV2ServerCommand, event: Event) {
  if (!personActions.has(command.type)) return event;
  const domain = event as Partial<OrchestrationV2DomainEvent>;
  if (!domain.threadId) return event;
  const runId =
    domain.runId ??
    (domain.type === "run.created" || domain.type === "run.updated"
      ? domain.payload?.id
      : undefined) ??
    ("runId" in command && "threadId" in command && command.threadId === domain.threadId
      ? command.runId
      : undefined);
  if (!runId) return event;
  const schedule = yield* DispatchSchedule;
  // A schedule can only use its saved authorization for the run that it actually creates.
  if (schedule !== null) {
    const message =
      command.type === "message.dispatch"
        ? command
        : command.type === "thread.create"
          ? command.initialMessage
          : undefined;
    if (
      domain.type !== "run.created" ||
      !message ||
      message.scheduledTaskId !== schedule.id ||
      domain.payload?.userMessageId !== message.messageId
    )
      return event;
  }
  const actor = yield* VerifiedInputAuthor;
  return {
    ...event,
    [stamp]: { threadId: domain.threadId, runId, actor, schedule } satisfies Change,
  };
});
