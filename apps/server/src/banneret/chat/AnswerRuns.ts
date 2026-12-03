import * as Clock from "effect/Clock";
import {
  ChatSettings,
  type ChatAsks,
  type LenientPage,
  CommandId,
  ProjectId,
  RunId,
  ThreadId,
  type OrchestrationV2Run,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import type { RelayEnrolment } from "../relay/Enrolment.ts";
import { featureEnabled } from "../Features.ts";
import { capReached, reviewThreadId, runReceipt, runUsage } from "./AnswerTurn.ts";
import { readAsks } from "./lenient.ts";

const decodeSettings = Schema.decodeUnknownEffect(ChatSettings);
const live = new Set(["preparing", "queued", "starting", "running", "waiting"]);
interface Row {
  origin: string;
  ask: string;
  handle: string;
  thread: string;
  project: string;
  run: string;
  maxTokens: number;
  maxSeconds: number;
  expires: number;
  stopReason: string | null;
  stopped: number;
}

// Open ask, woken or read from the inbox -> dispatch with a stable command id, then save the run.
// Only a saved run ends an ask here: a consumed delivery without one waits for the ask deadline.
// The run projection owns queued/answering. A finished or missing run closes its open ask.
// Closed remotely or over budget -> interrupt that exact run. Restart resumes from the saved row.
export const makeAnswerRuns = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const threads = yield* ThreadManagementService;
  yield* sql
    .withTransaction(
      Effect.gen(function* () {
        yield* sql`CREATE TABLE IF NOT EXISTS banneret_answer_runs (
      origin TEXT, ask TEXT, handle TEXT, thread TEXT, project TEXT, run TEXT,
      maxTokens INTEGER, maxSeconds INTEGER, expires INTEGER,
      stopReason TEXT, stopped INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(origin,ask)
    )`;
        const columns = yield* sql<{ name: string }>`PRAGMA table_info(banneret_answer_runs)`;
        if (!columns.some(({ name }) => name === "stopReason")) {
          yield* sql`ALTER TABLE banneret_answer_runs ADD COLUMN stopReason TEXT`;
          yield* sql`ALTER TABLE banneret_answer_runs ADD COLUMN stopped INTEGER NOT NULL DEFAULT 0`;
        }
      }),
    )
    .pipe(Effect.orDie);
  const settings = (relay: RelayEnrolment) =>
    relay.signedChat("GET", "me/settings").pipe(Effect.flatMap((r) => decodeSettings(r.body)));
  const policy = (relay: RelayEnrolment) => settings(relay).pipe(Effect.map((s) => s.agentAsks));
  const remember = (
    relay: RelayEnrolment,
    ask: string,
    handle: string,
    expires: string,
    run: Pick<OrchestrationV2Run, "id" | "threadId">,
    project: ProjectId,
    caps: { maxTokens: number; maxSeconds: number },
  ) =>
    sql`INSERT OR IGNORE INTO banneret_answer_runs (origin, ask, handle, thread, project, run, maxTokens, maxSeconds, expires) VALUES (${relay.origin},${ask},${handle},${run.threadId},${project},${run.id},${caps.maxTokens},${caps.maxSeconds},${Date.parse(expires)})`.pipe(
      Effect.orDie,
    );

  const check = Effect.fn(function* (row: Row, closed: boolean, relay?: RelayEnrolment) {
    const threadId = ThreadId.make(row.thread);
    const runId = RunId.make(row.run);
    const run = (yield* threads.getThreadRecords(threadId, ["runs"], { runIds: [runId] })).runs[0];
    const running = run && live.has(run.status);
    const reason =
      row.stopReason ??
      (running ? capReached(yield* runUsage(threads, run), row) : "turn_ended") ??
      ((yield* Clock.currentTimeMillis) >= row.expires ? "expired" : undefined);
    if (!closed && !reason) return;
    if (running)
      yield* threads.interruptThread({
        threadId,
        projectId: ProjectId.make(row.project),
        runId,
        commandId: CommandId.make("stop-ask:" + row.ask),
      });
    if (!closed && !row.ask.startsWith("self-")) {
      const feature = threadId === reviewThreadId(row.origin, row.ask) ? "reviewRequests" : "asks";
      if (!relay || !(yield* featureEnabled(feature, row.origin))) {
        yield* sql`UPDATE banneret_answer_runs SET stopReason=${reason ?? null}, stopped=${Number(!running)}
          WHERE origin=${row.origin} AND ask=${row.ask}`.pipe(Effect.orDie);
        return;
      }
      yield* relay
        .signedChat("POST", "asks/" + row.ask + "/answer", {
          none: true,
          asHandle: row.handle,
          reason: reason ?? "expired",
          receipt: run && (yield* runReceipt(threads, run, row.handle)),
        })
        .pipe(
          // Either way nothing is left to end, so the row goes. `not_found`: the ask names work
          // this person can no longer see.
          Effect.catchIf(
            (e) => e.code === "ask_closed" || e.code === "not_found",
            () => Effect.void,
          ),
        );
    }
    if (running) return;
    yield* sql`DELETE FROM banneret_answer_runs WHERE origin=${row.origin} AND ask=${row.ask}`.pipe(
      Effect.orDie,
    );
  });
  const rows = (relay: RelayEnrolment) =>
    sql<Row>`SELECT * FROM banneret_answer_runs WHERE origin=${relay.origin}`.pipe(Effect.orDie);
  const reconcile = Effect.fn(function* (relay: RelayEnrolment, remote: boolean) {
    const local = yield* rows(relay);
    if (!local.length) return;
    const open = new Set<string>();
    if (remote) {
      let cursor: string | null = null;
      do {
        const listed: LenientPage<ChatAsks> = yield* relay
          .signedChat(
            "GET",
            "asks?role=answerer&state=open&limit=100" +
              (cursor ? "&cursor=" + encodeURIComponent(cursor) : ""),
          )
          .pipe(Effect.flatMap((r) => readAsks(r.body)));
        for (const ask of listed.page.items) open.add(ask.id);
        // An ask this Hub cannot read is still open on the relay. Leaving it out would end its answer run.
        for (const id of listed.dropped) open.add(id);
        cursor = listed.page.nextCursor;
      } while (cursor);
    }
    for (const row of local)
      yield* check(row, remote && !row.ask.startsWith("self-") && !open.has(row.ask), relay).pipe(
        Effect.catchCause((c) => Effect.logWarning("Could not reconcile an answer turn", c)),
      );
  });
  const enforce = Effect.fn("AnswerRuns.enforce")(function* () {
    const active = yield* sql<Row>`SELECT * FROM banneret_answer_runs WHERE stopped=0`;
    for (const row of active)
      yield* check(row, false).pipe(
        Effect.catchCause((cause) => Effect.logWarning("Answer turn limit check failed", cause)),
      );
  });
  const monitor = Effect.sleep("1 second").pipe(
    Effect.andThen(enforce()),
    Effect.catchCause((cause) => Effect.logWarning("Could not scan active answer runs", cause)),
    Effect.forever,
  );
  return { remember, settings, policy, reconcile, monitor, rows };
});
