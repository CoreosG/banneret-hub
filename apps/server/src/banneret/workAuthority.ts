import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2ServerCommand,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import { VerifiedInputAuthor } from "./messageProvenance.ts";
import { createScheduleRevisions, DispatchSchedule } from "./scheduleRevision.ts";

const stamp = Symbol("Banneret work revision");
type Actor = "user" | "agent";
type Change = {
  readonly commandId: string;
  readonly threadId: ThreadId;
  readonly runId?: RunId;
  readonly actor: Actor;
};

// A visit can write a read receipt. It cannot change the run or authorize its work.
const readOnlyCommands: ReadonlySet<string> = new Set(["thread.visit"]);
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
  yield* createScheduleRevisions(sql).pipe(Effect.orDie);
  // Earlier provenance records did not cover every command. They cannot establish this revision.
  yield* sql`CREATE TABLE IF NOT EXISTS banneret_work_revisions (
    revision INTEGER PRIMARY KEY AUTOINCREMENT,
    thread_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    actor TEXT NOT NULL CHECK (actor IN ('user', 'agent')),
    person_verified INTEGER NOT NULL CHECK (person_verified IN (0, 1)),
    schedule_id TEXT,
    schedule_revision INTEGER,
    UNIQUE (thread_id, run_id)
  )`.pipe(Effect.orDie);
  return {
    record: Effect.fn("Banneret.recordWorkAuthority")(function* (
      events: ReadonlyArray<OrchestrationV2DomainEvent>,
    ) {
      const activation = yield* QueueActivation;
      const actor = yield* VerifiedInputAuthor;
      const schedule = yield* DispatchSchedule;
      const changes = new Map<string, Change>();
      const deleted = new Set<ThreadId>();
      for (const event of events) {
        if (event.type === "thread.deleted") deleted.add(event.threadId);
        let change = (event as { readonly [stamp]?: Change })[stamp];
        // Queue activation can be committed separately from the command that released it.
        if (
          event.threadId === activation &&
          event.type === "run.updated" &&
          event.payload.status === "starting"
        ) {
          change = {
            commandId: event.id,
            threadId: event.threadId,
            runId: event.payload.id,
            actor,
          };
        }
        if (change) {
          const { commandId, threadId, runId } = change;
          changes.set(
            `${commandId.length}:${commandId}${threadId.length}:${threadId}${runId ?? ""}`,
            change,
          );
        }
      }
      for (const thread of deleted) {
        yield* sql`DELETE FROM banneret_work_revisions WHERE thread_id = ${thread}`;
      }
      for (const change of changes.values()) {
        if (deleted.has(change.threadId)) continue;
        yield* sql`INSERT INTO banneret_work_revisions
          (thread_id, run_id, actor, person_verified, schedule_id, schedule_revision)
          VALUES (${change.threadId}, ${change.runId ?? ""}, ${change.actor}, ${change.actor === "user" ? 1 : 0}, ${schedule?.id ?? null}, ${schedule?.revision ?? null})
          ON CONFLICT (thread_id, run_id) DO UPDATE SET revision = excluded.revision,
            actor = excluded.actor, person_verified = excluded.person_verified,
            schedule_id = excluded.schedule_id, schedule_revision = excluded.schedule_revision`;
      }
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
  const [authority] = yield* sql<{
    revision: number;
    actor: Actor;
    person_verified: number;
  }>`SELECT w.revision, w.actor,
      CASE WHEN w.person_verified = 1 AND (w.schedule_id IS NULL OR w.schedule_revision = s.revision)
        THEN 1 ELSE 0 END AS person_verified
    FROM banneret_work_revisions w LEFT JOIN banneret_schedule_revisions s ON s.task_id = w.schedule_id
    WHERE w.thread_id = ${threadId} AND w.run_id IN (${runId}, '')
    ORDER BY w.revision DESC LIMIT 1`;
  if (!authority) return undefined;
  return {
    actor: authority.actor,
    personVerified: authority.person_verified === 1,
    revision: authority.revision,
  };
});

export const effectiveWorkAuthor = (threadId: ThreadId, runId: RunId) =>
  currentWorkAuthority(threadId, runId).pipe(
    Effect.map((authority): Actor => (authority?.personVerified ? "user" : "agent")),
  );

/** A stamp reaches the authority table only when the command's events commit. */
export const stampWorkAuthority = Effect.fn("Banneret.stampWorkAuthority")(function* <
  Event extends object,
>(command: OrchestrationV2ServerCommand, event: Event) {
  if (readOnlyCommands.has(command.type)) return event;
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
  const actor = yield* VerifiedInputAuthor;
  return {
    ...event,
    [stamp]: {
      commandId: command.commandId,
      threadId: domain.threadId,
      ...(runId ? { runId } : {}),
      actor,
    } satisfies Change,
  };
});
