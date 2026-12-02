import {
  CommandId,
  MessageId,
  type OrchestratorMcpFailure,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import { WorkflowInputError } from "../workflows/Workflows.ts";
import { BanneretEnrolment, type RelayEnrolment } from "./relay/Enrolment.ts";
import { patchRelaySettings, readRelayPause } from "./RelayPause.ts";
import type { ThreadManagementServiceShape } from "../orchestration-v2/ThreadManagementService.ts";

// Saved switch | pause / Stop all -> paused | resume -> running | restart -> saved value.
// FIFO in SQLite | paused delivery -> append | running + receipt -> remove head.
// A process-local lock orders changes. Stable command ids cover a crash before dequeue.
// Starts may proceed together. A switch change waits for all admitted starts to finish dispatch.
const permits = 1024;
const gate = Semaphore.makeUnsafe(permits);
export const admission = gate.withPermits(permits);
const dispatch = gate.withPermits(1);
export const makePauseStore = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const enrolment = yield* BanneretEnrolment;
  yield* sql`CREATE TABLE IF NOT EXISTS banneret_pause (singleton INTEGER PRIMARY KEY)`.pipe(
    Effect.orDie,
  );
  yield* sql`CREATE TABLE IF NOT EXISTS banneret_held (id TEXT NOT NULL UNIQUE, thread TEXT NOT NULL, project TEXT NOT NULL, body TEXT NOT NULL, owner INTEGER NOT NULL)`.pipe(
    Effect.orDie,
  );
  const paused = sql`SELECT 1 FROM banneret_pause LIMIT 1`.pipe(
    Effect.map((rows) => rows.length > 0),
    Effect.orDie,
  );
  const joined = Effect.gen(function* () {
    const relays: RelayEnrolment[] = [];
    for (const view of yield* enrolment.list) {
      if (view.state !== "configured") continue;
      const relay = yield* enrolment.relay(view.relayOrigin);
      if (relay !== undefined) relays.push(relay);
    }
    return relays;
  });
  const relayBlocked = (relay: Pick<RelayEnrolment, "signedChat">, company = false) =>
    readRelayPause(relay).pipe(
      Effect.map((state) => state.agentsPaused || (company && state.companyPaused === true)),
      // An unreadable switch cannot authorize a new automatic start.
      Effect.orElseSucceed(() => true),
    );
  type DeliveryRelay = Pick<RelayEnrolment, "origin" | "signedChat">;
  const blocked = Effect.fn("BanneretPause.blocked")(function* (delivery?: DeliveryRelay) {
    if (yield* paused) return true;
    const relays: DeliveryRelay[] = yield* joined;
    if (delivery !== undefined && !relays.some((relay) => relay.origin === delivery.origin))
      relays.push(delivery);
    for (const relay of relays)
      if (yield* relayBlocked(relay, relay.origin === delivery?.origin)) return true;
    return false;
  });
  const held = sql<{ count: number }>`SELECT count(*) AS count FROM banneret_held`.pipe(
    Effect.map((r) => Number(r[0]?.count ?? 0)),
    Effect.orDie,
  );
  const set = (value: boolean) =>
    (value
      ? sql`INSERT OR IGNORE INTO banneret_pause VALUES (1)`
      : sql`DELETE FROM banneret_pause`
    ).pipe(Effect.asVoid, Effect.orDie);
  const setPersonal = Effect.fn("BanneretPause.setPersonal")(function* (
    value: boolean,
    relay?: RelayEnrolment,
  ) {
    if (relay !== undefined) {
      yield* patchRelaySettings(relay, { agentsPaused: value });
      if (value) return;
    }
    yield* set(value);
  });
  const hold = (id: string, thread: string, project: string, body: string, owner: boolean) =>
    sql`INSERT OR IGNORE INTO banneret_held VALUES (${id},${thread},${project},${body},${Number(owner)})`.pipe(
      Effect.asVoid,
      Effect.orDie,
    );
  const drain = Effect.fn("BanneretPause.drain")(function* (
    threads: Pick<ThreadManagementServiceShape, "getThreadShell" | "sendToThread" | "hasReceipt">,
    deliveryRelay?: (
      threadId: ThreadId,
    ) => Effect.Effect<RelayEnrolment | undefined, OrchestratorMcpFailure>,
  ) {
    if (yield* blocked()) return;
    const rows = yield* sql<{
      id: string;
      thread: string;
      project: string;
      body: string;
      owner: number;
    }>`SELECT * FROM banneret_held ORDER BY rowid`.pipe(Effect.orDie);
    const deferred = new Set<string>();
    for (const row of rows) {
      const commandId = CommandId.make(row.id);
      const threadId = ThreadId.make(row.thread);
      const target = yield* threads.getThreadShell(threadId);
      if (
        target &&
        !target.deletedAt &&
        !target.archivedAt &&
        target.projectId === row.project &&
        !(yield* threads.hasReceipt(commandId))
      ) {
        const relay = deliveryRelay === undefined ? undefined : yield* deliveryRelay(threadId);
        if (yield* blocked()) return;
        if (relay !== undefined) {
          if (deferred.has(relay.origin)) continue;
          if (yield* relayBlocked(relay, true)) {
            deferred.add(relay.origin);
            continue;
          }
        }
        yield* threads.sendToThread({
          threadId,
          projectId: ProjectId.make(row.project),
          commandId,
          messageId: MessageId.make(row.id),
          text: row.body,
          attachments: [],
          mode: "queue",
          createdBy: row.owner ? "user" : "agent",
          creationSource: "server",
        });
      }
      yield* sql`DELETE FROM banneret_held WHERE id=${row.id}`.pipe(Effect.orDie);
    }
  });
  const whenRunning = <A, E, R, B, F, S>(
    work: Effect.Effect<A, E, R>,
    skipped: Effect.Effect<B, F, S>,
    delivery?: DeliveryRelay,
  ) =>
    dispatch(
      Effect.flatMap(blocked(delivery), (stopped): Effect.Effect<A | B, E | F, R | S> =>
        stopped ? skipped : work,
      ),
    );
  const workflowSweep = <A, E, R>(
    definitions: ReadonlyArray<{ readonly triggers: ReadonlyArray<{ readonly kind: string }> }>,
    work: Effect.Effect<A, E, R>,
  ) =>
    definitions.some(({ triggers }) => triggers.some(({ kind }) => kind !== "webhook"))
      ? whenRunning(work, Effect.void)
      : Effect.void;
  const reason = "Automatic work is paused.";
  const hookStart = <A, E, R>(start: Effect.Effect<A, E, R>) =>
    whenRunning(start, Effect.fail(new WorkflowInputError({ problem: reason })));
  // A manual run ignores the pause. A paused webhook delivery fails with the caller's skip error;
  // any other paused trigger reports that it started nothing.
  const scheduledRun = <A, E, R, T, F>(
    trigger: string,
    run: Effect.Effect<A, E, R>,
    task: T,
    WebhookSkip: (new (props: { reason: string }) => F) | undefined,
  ) =>
    trigger === "manual"
      ? run
      : whenRunning(
          run,
          Effect.suspend(() =>
            WebhookSkip
              ? Effect.fail(new WebhookSkip({ reason }))
              : Effect.succeed({ task, threadId: null, dispatchFailed: false }),
          ),
        );
  return {
    paused,
    joined,
    held,
    set,
    setPersonal,
    hold,
    drain,
    whenRunning,
    hookStart,
    scheduledRun,
    workflowSweep,
  };
});
