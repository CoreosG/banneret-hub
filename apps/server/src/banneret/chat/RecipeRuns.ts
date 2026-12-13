import { payloadHash } from "../sensitiveActions.ts";
// Banneret Hub: the runs of recipes (PRD-ORCH-thread-header R63 to R67, R84 to R87). A lane delivery for a
// recipe handle starts one run: a new chat in the recipe's project, the recipe's instructions as the brief,
// the lane's words as quoted data. The run returns its result as data; the Hub posts it once, as the recipe.

// State of a run, per delivery. A move is one conditional update, so only one caller wins it.
//   (none)      | inside the window; OK needed or not   | awaiting_ok / queued | row saved, delivery unconsumed
//   awaiting_ok | the owner says Run / Skip              | queued / skipped     | skipped: the delivery is refused
//   queued      | project still here, slot and hour ok   | running              | chat made, turn sent, consumed

//   queued, awaiting_ok | window or delivery expired     | expired              | delivery refused, slot freed
//   queued      | project left the workspace             | failed               | delivery refused (project_moved)
//   running     | result, posting `now`, not kept        | posting              | one relay call, then posted
//   running     | posting `keep`, or the run keeps       | kept                 | owner posts (posting) or discards

//   running     | no result, or the run failed           | failed               | a line says so; an ask ends unanswered
//   running     | over 30 minutes                        | stopping             | interrupt retried, then failed
//   posting     | relay refused / unreachable            | kept / posting       | kept when refused, retried otherwise

// A post that lands but is not recorded is retried: the answer then finds its ask closed, which counts as posted.
import {
  type ChatDelivery,
  CommandId,
  MessageId,
  ProjectId,
  RecipeContext,
  RunId,
  ThreadId,
  RECIPE_DRAFT_MAX,
  type BanneretRecipeRun,
  type ModelSelection,
  type RecipeRunCard,
} from "@t3tools/contracts";
// oxlint-disable effecttsgo/node-builtin-import -- a stable synchronous hash for ids made from a delivery.
import * as NodeCrypto from "node:crypto";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import { ProviderRegistry } from "../../provider/ProviderRegistry.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { UsageGuard } from "../usageGuard/Guard.ts";
import { modelForNewThread } from "../Orchestrator.ts";
import { toolAsksFirst } from "../workspacePolicy.ts";
import type { RelayEnrolment } from "../relay/Enrolment.ts";
import { laneDeliveryText, laneNonce } from "./LaneText.ts";
import { askUnavailable, readRecipeAsk } from "./RecipeAskDraft.ts";
import { RECIPE_THREAD_PREFIX, laneWakeKey } from "./LaneWake.ts";
import type { writeRecipeReport } from "./RecipeReport.ts";
import type { loadRecipeRunContext } from "./RecipeRunContext.ts";
import { makeRecipes, recipeChecks, recipeContext, type RecipeRow } from "./Recipes.ts";
import { HeldOriginals, OUTPUT_NOT_KEPT } from "../safety/heldOriginals.ts";

const live = new Set(["preparing", "queued", "starting", "running", "waiting"]);
const failed = new Set(["failed", "cancelled", "interrupted", "stopped"]);

/** A run that has not ended by now is stopped and failed. */
export const RECIPE_RUN_MAX_MS = 30 * 60_000;
const HOUR_MS = 3_600_000;

const INVOCATION_MAX_BYTES = 1000;
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

const invocationExcerpt = (text: string) => {
  if (Buffer.byteLength(text) <= INVOCATION_MAX_BYTES) return text;
  const ellipsis = "…";
  let remaining = INVOCATION_MAX_BYTES - Buffer.byteLength(ellipsis);
  let end = 0;
  for (const { segment, index } of graphemes.segment(text)) {
    remaining -= Buffer.byteLength(segment);
    if (remaining < 0) break;
    end = index + segment.length;
  }
  return text.slice(0, end) + ellipsis;
};
const StoredContext = Schema.fromJsonString(Schema.NullOr(RecipeContext));
const encodeContext = Schema.encodeSync(StoredContext);
const decodeContext = Schema.decodeSync(StoredContext);

/** What a run returns as data; the Hub posts `result` unless the run or the recipe keeps it. */
const RECIPE_RESULT_SCHEMA = {
  type: "object",
  properties: {
    result: { type: "string", description: "What to post in the lane, in plain words." },
    keep: {
      type: "boolean",
      description: "true to keep the result back and ask the owner before anything posts.",
    },
    keepReason: { type: "string", description: "Why it is kept, when keep is true." },
    report: {
      type: "string",
      description: "A short report for the owner's orchestrator, when requested.",
    },
  },
  required: ["result", "keep"],
  additionalProperties: false,
} as const;
const decodeResult = Schema.decodeUnknownOption(
  Schema.Struct({
    result: Schema.String,
    keep: Schema.Boolean,
    keepReason: Schema.optionalKey(Schema.String),
    report: Schema.optionalKey(Schema.String),
  }),
);

export interface RunRow {
  readonly origin: string;
  readonly delivery: string;
  readonly handle: string;
  readonly recipe: string;
  readonly name: string;
  readonly conversation: string;
  readonly root: string;
  readonly message: string;
  readonly ask: string | null;
  readonly state: BanneretRecipeRun["state"];
  readonly created: number;
  /** When the delivery stops being valid at the relay. */
  readonly expires: number;
  /** The recipe's start window as it was when the run was invoked. */
  readonly window_ms: number;
  readonly invoker: string | null;
  readonly invocation: string | null;
  readonly project: string;
  readonly posting: "now" | "keep" | "orchestrator";
  readonly thread: string | null;
  readonly run: string | null;
  readonly started: number | null;
  /** Relay posts begun for this run; a retry may find its first one landed. */
  readonly attempts: number;
  readonly reason: string | null;
  readonly draft: string | null;
}

const RecipePostSnapshot = Schema.Struct({
  origin: Schema.String,
  delivery: Schema.String,
  handle: Schema.String,
  name: Schema.String,
  conversation: Schema.String,
  root: Schema.String,
  ask: Schema.NullOr(Schema.String),
  draft: Schema.String,
});
type RecipePostSnapshot = typeof RecipePostSnapshot.Type;
const StoredRecipePost = Schema.fromJsonString(RecipePostSnapshot);
const postFromJson = Schema.decodeUnknownOption(StoredRecipePost);
const encodePost = Schema.encodeSync(StoredRecipePost);
const postSnapshot = (row: RunRow, text: string): RecipePostSnapshot => ({
  origin: row.origin,
  delivery: row.delivery,
  handle: row.handle,
  name: row.name,
  conversation: row.conversation,
  root: row.root,
  ask: row.ask,
  draft: text,
});

const recipeRunId = (origin: string, delivery: string) =>
  NodeCrypto.createHash("sha256")
    .update(origin + "/" + delivery)
    .digest("hex")
    .slice(0, 32);
// The relay sees a label, never a local chat id. The owner resolves it through the recipe RPC.
const runLabel = (row: Pick<RunRow, "name" | "origin" | "delivery">) =>
  row.name +
  " · " +
  NodeCrypto.createHash("sha256")
    .update(JSON.stringify(["recipe-card", row.origin, row.delivery]))
    .digest("hex")
    .slice(0, 12);

const recipeThreadId = (origin: string, delivery: string) =>
  ThreadId.make(RECIPE_THREAD_PREFIX + recipeRunId(origin, delivery));

type NewRow = Omit<RunRow, "thread" | "run" | "started" | "attempts" | "reason" | "draft">;

export const makeRecipeRunStore = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS banneret_recipe_runs (
    origin TEXT NOT NULL, delivery TEXT NOT NULL, handle TEXT NOT NULL, recipe TEXT NOT NULL,
    name TEXT NOT NULL, conversation TEXT NOT NULL, root TEXT NOT NULL, message TEXT NOT NULL,
    ask TEXT, state TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL,
    window_ms INTEGER NOT NULL, invoker TEXT, invocation TEXT, project TEXT NOT NULL,
    posting TEXT NOT NULL, thread TEXT, run TEXT, started INTEGER, attempts INTEGER NOT NULL DEFAULT 0,
    reason TEXT, draft TEXT, updated INTEGER NOT NULL,
    PRIMARY KEY (origin, delivery)
  )`.pipe(Effect.orDie);
  // Clear copies from runs that settled before terminal transitions began clearing the draft.
  yield* sql`UPDATE banneret_recipe_runs SET draft = NULL, reason = NULL
    WHERE (draft IS NOT NULL OR reason IS NOT NULL) AND state IN ('posted', 'discarded')`.pipe(
    Effect.orDie,
  );
  yield* sql`CREATE TABLE IF NOT EXISTS banneret_recipe_run_context (
    origin TEXT NOT NULL, delivery TEXT NOT NULL, configuration TEXT NOT NULL,
    PRIMARY KEY (origin, delivery)
  )`.pipe(Effect.orDie);
  yield* sql`CREATE TABLE IF NOT EXISTS banneret_recipe_run_ask_drafts (
    origin TEXT NOT NULL, delivery TEXT NOT NULL,
    PRIMARY KEY (origin, delivery)
  )`.pipe(Effect.orDie);
  yield* sql`CREATE TABLE IF NOT EXISTS banneret_recipe_approved_posts (
    origin TEXT NOT NULL, delivery TEXT NOT NULL, snapshot TEXT NOT NULL, hash TEXT NOT NULL,
    PRIMARY KEY (origin, delivery)
  )`.pipe(Effect.orDie);
  const configuration = (row: RunRow) =>
    sql<{ configuration: string }>`SELECT configuration
    FROM banneret_recipe_run_context WHERE origin = ${row.origin} AND delivery = ${row.delivery}`.pipe(
      Effect.orDie,
      Effect.map(([value]) =>
        value === undefined ? undefined : decodeContext(value.configuration),
      ),
    );
  const get = (origin: string, delivery: string) =>
    sql<RunRow>`SELECT * FROM banneret_recipe_runs WHERE origin = ${origin} AND delivery = ${delivery}`.pipe(
      Effect.orDie,
      Effect.map((rows) => rows[0]),
    );
  const count = <E>(query: Effect.Effect<ReadonlyArray<{ n: number }>, E>) =>
    query.pipe(
      Effect.orDie,
      Effect.map((rows) => rows[0]?.n ?? 0),
    );
  return {
    get,
    configuration,
    approvePost: Effect.fn("RecipeRuns.approvePost")(function* (
      row: RunRow,
      from: "running" | "kept" | "reviewing",
      snapshot: RecipePostSnapshot,
      now: number,
    ) {
      return yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const changed = yield* sql<{ delivery: string }>`
          UPDATE banneret_recipe_runs SET state = 'posting_approved', updated = ${now}, draft = ${snapshot.draft}
          WHERE origin = ${row.origin} AND delivery = ${row.delivery} AND state = ${from}
            AND draft IS ${row.draft} AND handle = ${row.handle} AND conversation = ${row.conversation}
            AND root = ${row.root} AND ask IS ${row.ask} RETURNING delivery`;
            if (changed.length === 0) return false;
            yield* sql`INSERT INTO banneret_recipe_approved_posts (origin, delivery, snapshot, hash)
          VALUES (${snapshot.origin}, ${snapshot.delivery}, ${encodePost(snapshot)}, ${payloadHash(snapshot)})
          ON CONFLICT(origin, delivery) DO UPDATE SET snapshot = excluded.snapshot, hash = excluded.hash`;
            return true;
          }),
        )
        .pipe(Effect.orDie);
    }),
    approvedPost: Effect.fn("RecipeRuns.approvedPost")(function* (row: RunRow) {
      const [saved] = yield* sql<{ snapshot: string; hash: string }>`SELECT snapshot, hash
        FROM banneret_recipe_approved_posts WHERE origin = ${row.origin} AND delivery = ${row.delivery}`.pipe(
        Effect.orDie,
      );
      if (!saved) return undefined;
      const snapshot = Option.getOrUndefined(postFromJson(saved.snapshot));
      return snapshot?.origin === row.origin &&
        snapshot.delivery === row.delivery &&
        payloadHash(snapshot) === saved.hash
        ? snapshot
        : undefined;
    }),
    clearApprovedPost: (row: RunRow, snapshot: RecipePostSnapshot) =>
      sql`DELETE FROM banneret_recipe_approved_posts
      WHERE origin = ${row.origin} AND delivery = ${row.delivery} AND hash = ${payloadHash(snapshot)}`.pipe(
        Effect.orDie,
        Effect.asVoid,
      ),
    relayDraft: (row: Pick<RunRow, "origin" | "delivery">) =>
      sql<{ present: number }>`SELECT 1 AS present FROM banneret_recipe_run_ask_drafts
        WHERE origin = ${row.origin} AND delivery = ${row.delivery}`.pipe(
        Effect.orDie,
        Effect.map((rows) => rows.length > 0),
      ),
    snapshot: Effect.fn("RecipeRuns.snapshot")(function* (
      row: RunRow,
      context: RecipeContext | undefined,
    ) {
      yield* sql`INSERT OR IGNORE INTO banneret_recipe_run_context (origin, delivery, configuration)
        VALUES (${row.origin}, ${row.delivery}, ${encodeContext(context ?? null)})`.pipe(
        Effect.orDie,
      );
      return (yield* configuration(row)) ?? undefined;
    }),
    list: (origin: string, recipe?: string) =>
      (recipe === undefined
        ? sql<RunRow>`SELECT * FROM banneret_recipe_runs WHERE origin = ${origin} ORDER BY created DESC LIMIT 200`
        : sql<RunRow>`SELECT * FROM banneret_recipe_runs WHERE origin = ${origin} AND recipe = ${recipe} ORDER BY created DESC LIMIT 200`
      ).pipe(Effect.orDie),
    controlsAskDraft: (origin: string, askId: string) =>
      count(sql<{ n: number }>`SELECT COUNT(*) AS n FROM banneret_recipe_runs
        WHERE origin = ${origin} AND ask = ${askId}
          AND state IN ('drafting', 'kept', 'reviewing', 'posting_approved', 'discarding')`).pipe(
        Effect.map((n) => n > 0),
      ),
    reviewing: (origin: string) =>
      sql<RunRow>`SELECT * FROM banneret_recipe_runs WHERE origin = ${origin}
        AND state = 'reviewing' AND posting = 'orchestrator' ORDER BY created DESC`.pipe(
        Effect.orDie,
      ),
    pending: (origin: string) =>
      sql<RunRow>`SELECT * FROM banneret_recipe_runs WHERE origin = ${origin}
        AND state IN ('awaiting_ok', 'kept') ORDER BY created DESC`.pipe(Effect.orDie),
    forCard: Effect.fn("RecipeRuns.forCard")(function* (origin: string, card: RecipeRunCard) {
      const { match, conversationId } = card;
      if (match.kind === "ask") {
        const [row] = yield* sql<RunRow>`SELECT * FROM banneret_recipe_runs
          WHERE origin = ${origin} AND conversation = ${conversationId} AND ask = ${match.askId}
            AND state = 'posted' AND thread IS NOT NULL ORDER BY created DESC LIMIT 1`;
        return row;
      }
      if (!/ · [a-f0-9]{12}$/.test(match.label)) return undefined;
      const rows = yield* sql<RunRow>`SELECT * FROM banneret_recipe_runs
        WHERE origin = ${origin} AND conversation = ${conversationId} AND handle = ${match.handleId}
          AND state = 'posted' AND thread IS NOT NULL`;
      const found = rows.filter((row) => runLabel(row) === match.label);
      return found.length === 1 ? found[0] : undefined;
    }, Effect.orDie),
    /** Runs that hold a slot of their recipe: a chat is running or being stopped. */
    active: (origin: string, recipe: string) =>
      count(sql<{ n: number }>`SELECT COUNT(*) AS n FROM banneret_recipe_runs
        WHERE origin = ${origin} AND recipe = ${recipe} AND state IN ('running', 'stopping')`),
    /** Runs the recipe started since `since`, for its hourly cap. */
    startedSince: (origin: string, recipe: string, since: number) =>
      count(sql<{ n: number }>`SELECT COUNT(*) AS n FROM banneret_recipe_runs
        WHERE origin = ${origin} AND recipe = ${recipe} AND started >= ${since}`),
    /** Runs that still need something done by this machine. */
    open: (origin: string) =>
      sql<RunRow>`SELECT * FROM banneret_recipe_runs WHERE origin = ${origin}
        AND state IN ('queued', 'awaiting_ok', 'running', 'stopping', 'drafting', 'posting', 'posting_approved', 'discarding', 'reviewing')`.pipe(
        Effect.orDie,
      ),
    insert: (row: NewRow, now: number, relayDraft = false) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            yield* sql`INSERT OR IGNORE INTO banneret_recipe_runs
        (origin, delivery, handle, recipe, name, conversation, root, message, ask, state, created, expires,
         window_ms, invoker, invocation, project, posting, updated)
        VALUES (${row.origin}, ${row.delivery}, ${row.handle}, ${row.recipe}, ${row.name}, ${row.conversation},
          ${row.root}, ${row.message}, ${row.ask}, ${row.state}, ${row.created}, ${row.expires},
          ${row.window_ms}, ${row.invoker}, ${row.invocation}, ${row.project}, ${row.posting}, ${now})`;
            if (relayDraft) {
              yield* sql`INSERT OR IGNORE INTO banneret_recipe_run_ask_drafts (origin, delivery)
            VALUES (${row.origin}, ${row.delivery})`;
            }
          }),
        )
        .pipe(Effect.orDie),
    /** Counts a relay post begun, before the call, so a retry knows the first may have landed. */
    attempt: (row: Pick<RunRow, "origin" | "delivery">) =>
      sql`UPDATE banneret_recipe_runs SET attempts = attempts + 1
        WHERE origin = ${row.origin} AND delivery = ${row.delivery}`.pipe(
        Effect.orDie,
        Effect.asVoid,
      ),
    /**
     * Moves a run to its next state only from the states the table allows, in one update. True for the
     * caller whose update changed the row; any other caller gets false and does nothing.
     */
    move: (
      row: Pick<RunRow, "origin" | "delivery">,
      from: ReadonlyArray<RunRow["state"]>,
      to: RunRow["state"],
      now: number,
      fields: Partial<Pick<RunRow, "thread" | "run" | "reason" | "draft" | "started">> = {},
    ) =>
      sql<{ delivery: string }>`UPDATE banneret_recipe_runs SET state = ${to}, updated = ${now},
          thread = COALESCE(${fields.thread ?? null}, thread), run = COALESCE(${fields.run ?? null}, run),
          started = COALESCE(${fields.started ?? null}, started),
          reason = CASE WHEN ${to} IN ('posted', 'discarded') THEN NULL
            ELSE COALESCE(${fields.reason ?? null}, reason) END,
          draft = CASE WHEN ${to} IN ('posted', 'discarded') THEN NULL
            ELSE COALESCE(${fields.draft ?? null}, draft) END
        WHERE origin = ${row.origin} AND delivery = ${row.delivery}
          AND state IN ${sql.in(from as string[])} RETURNING delivery`.pipe(
        Effect.orDie,
        Effect.map((rows) => rows.length > 0),
      ),
  };
});
type RunStore = Effect.Success<typeof makeRecipeRunStore>;

export const toRecipeRun = (row: RunRow): BanneretRecipeRun => ({
  deliveryId: row.delivery,
  recipeId: row.recipe,
  recipeName: row.name,
  state: row.state,
  conversationId: row.conversation,
  ...((row.state === "awaiting_ok" || row.state === "kept") &&
    row.invoker !== null && {
      invocation: { from: row.invoker, text: row.invocation ?? "" },
    }),
  ...(row.thread !== null && { threadId: row.thread }),
  createdAt: DateTime.formatIso(DateTime.makeUnsafe(row.created)),
  ...(row.reason !== null && { reason: row.reason }),
  ...(row.state === "kept" && row.draft !== null && { draft: row.draft }),
});

const closed = (e: { readonly code?: string }) =>
  e.code === "ask_closed" || e.code === "not_found" || e.code === "ask_expired";

/**
 * Posts a run's result as the recipe's handle: the ask's answer when its ask is still open, else one
 * message in the reply thread of the invocation (its key comes from the delivery, so a repeat is the same
 * post). On a retry, an ask already closed means the first answer landed: nothing more is posted.
 */
const postResult = Effect.fn("RecipeRuns.post")(function* (
  relay: RelayEnrolment,
  row: RecipePostSnapshot,
  relayDraft: boolean,
) {
  const body = row.draft;
  if (row.ask !== null) {
    const ask = yield* readRecipeAsk(relay, row.ask);
    if (ask?.state === "answered" && ask.answer?.by === row.handle) return;
    if (!ask || ask.to.kind === "person" || ask.to.handle !== row.handle)
      return yield* askUnavailable;
    if (ask.state === "expired") {
      return yield* askUnavailable;
    } else if (ask?.state === "draft" && relayDraft) {
      yield* relay.signedChat("POST", "asks/" + encodeURIComponent(row.ask) + "/confirm", {
        post: true,
        text: body,
      });
      return;
    } else if (ask.state === "open") {
      // A refused staging write can be corrected by the owner's edited answer.
      const path = "asks/" + encodeURIComponent(row.ask);
      yield* relay.signedChat("POST", path + "/answer", { asHandle: row.handle, text: body });
      if (ask.mode === "draft") {
        yield* relay.signedChat("POST", path + "/confirm", { post: true, text: body });
      }
      return;
    } else {
      return yield* askUnavailable;
    }
  }
  yield* relay.signedChat("POST", "messages", {
    asHandle: row.handle,
    conversationId: row.conversation,
    threadRootId: row.root,
    key: "recipe-run-" + row.delivery,
    text: body,
    card: {
      title: "Recipe run",
      tone: "ok",
      fields: [{ label: "Run", value: runLabel(row) }],
      links: [],
    },
  });
});

/** An ask whose run produced nothing ends unanswered, so the asker hears why at once. */
const endAsk = (relay: RelayEnrolment, row: RunRow, reason: string) =>
  row.ask === null
    ? Effect.void
    : relay
        .signedChat("POST", "asks/" + encodeURIComponent(row.ask) + "/answer", {
          asHandle: row.handle,
          none: true,
          reason,
        })
        .pipe(
          Effect.catchIf(closed, () => Effect.void),
          Effect.asVoid,
        );

/** The relay refuses a delivery this machine will not run: the asker or poster hears `not_delivered`. */
const refuseDelivery = (relay: RelayEnrolment, row: RunRow, reason: string) =>
  relay
    .signedChat("POST", "deliveries/" + encodeURIComponent(row.delivery) + "/refuse", {
      asHandle: row.handle,
      reason,
    })
    .pipe(Effect.ignore);

const finishRelayDraft = Effect.fn("RecipeRuns.finishRelayDraft")(function* (
  store: RunStore,
  relay: RelayEnrolment,
  row: RunRow,
  action: "stage" | "discard",
  stageTo: "kept" | "reviewing" = "kept",
) {
  if (row.ask === null) return;
  const ask = yield* readRecipeAsk(relay, row.ask);
  const target = ask?.to.kind !== "person" && ask?.to.handle === row.handle;
  const active = target && (ask.state === "open" || ask.state === "draft");
  const path = "asks/" + encodeURIComponent(row.ask);
  const now = yield* Clock.currentTimeMillis;
  const from = action === "stage" ? "drafting" : "discarding";
  if (active) {
    const change =
      action === "stage"
        ? ask.state === "open" && ask.mode === "draft"
          ? relay.signedChat("POST", path + "/answer", {
              asHandle: row.handle,
              text: row.draft ?? "",
            })
          : Effect.void
        : ask.state === "draft"
          ? relay.signedChat("POST", path + "/confirm", { post: false })
          : relay.signedChat("POST", path + "/answer", {
              asHandle: row.handle,
              none: true,
              reason: "discarded",
            });
    const result = yield* change.pipe(Effect.result);
    if (result._tag === "Failure") {
      const error = result.failure;
      if (error.retryable || closed(error)) return;
      yield* store.move(row, [from], "kept", now, { reason: "post_refused:" + error.code });
      return;
    }
  }
  const state =
    ask?.state === "answered" && ask.answer?.by === row.handle
      ? "posted"
      : action === "stage"
        ? stageTo
        : "discarded";
  yield* store.move(row, [from], state, now);
});

/**
 * One relay post of a result held in `posting`. Done: posted. Refused for good (a secret, a limit): kept for
 * the owner. Unreachable: stays `posting` and is tried again.
 */
const sendPosting = Effect.fn("RecipeRuns.sendPosting")(function* (
  store: RunStore,
  relay: RelayEnrolment,
  row: RunRow,
  approved?: RecipePostSnapshot,
) {
  const now = yield* Clock.currentTimeMillis;
  const snapshot = approved ?? (yield* store.approvedPost(row));
  if (!snapshot) {
    yield* store.move(row, ["posting_approved"], "kept", now, { reason: "kept_for_person" });
    return;
  }
  yield* store.attempt(row);
  const relayDraft = yield* store.relayDraft(row);
  const pending = "posting_approved";
  yield* postResult(relay, snapshot, relayDraft).pipe(
    Effect.matchEffect({
      onSuccess: () =>
        store
          .move(row, [pending], "posted", now)
          .pipe(Effect.andThen(store.clearApprovedPost(row, snapshot))),
      onFailure: (e) =>
        e.retryable === true
          ? Effect.void
          : store
              .move(row, [pending], "kept", now, {
                reason: "post_refused:" + (e.code ?? "error"),
              })
              .pipe(Effect.andThen(store.clearApprovedPost(row, snapshot))),
    }),
  );
});

/**
 * The owner decides on a kept result. Post and Discard are one conditional update each, so when both
 * are clicked, or one twice, only the first wins and the other finds nothing waiting.
 */
export const settleKept = Effect.fn("RecipeRuns.settleKept")(function* (
  store: RunStore,
  relay: RelayEnrolment,
  delivery: string,
  decision: "post" | "discard",
  editedText?: string,
) {
  const row = yield* store.get(relay.origin, delivery);
  if (!row || row.state !== "kept") return false;
  return yield* decideDraft(store, relay, row, "kept", decision, editedText);
});

export const settleOrchestratorDraft = Effect.fn("RecipeRuns.settleOrchestratorDraft")(function* (
  store: RunStore,
  relay: RelayEnrolment,
  row: RunRow,
  decision: "post" | "discard" | "edit" | "pass",
  editedText?: string,
) {
  // A run routed to the person cannot be taken over, even with its delivery id.
  if (row.origin !== relay.origin || row.posting !== "orchestrator" || row.state !== "reviewing") {
    return false;
  }
  // Staged relay drafts require a verified person to make their final decision.
  if (decision !== "pass" && row.ask !== null) {
    if (yield* store.relayDraft(row)) return false;
    const ask = yield* readRecipeAsk(relay, row.ask);
    if (!ask || ask.mode === "draft" || ask.state === "draft") return false;
  }
  if (decision === "edit" || decision === "pass") {
    if (decision === "edit" && !editedText?.trim()) return false;
    const now = yield* Clock.currentTimeMillis;
    return yield* store.move(
      row,
      ["reviewing"],
      decision === "pass" ? "kept" : "reviewing",
      now,
      decision === "edit" && editedText !== undefined ? { draft: editedText } : {},
    );
  }
  return yield* decideDraft(store, relay, row, "reviewing", decision);
});

const decideDraft = Effect.fn("RecipeRuns.decideDraft")(function* (
  store: RunStore,
  relay: RelayEnrolment,
  row: RunRow,
  from: "kept" | "reviewing",
  decision: "post" | "discard",
  editedText?: string,
) {
  const now = yield* Clock.currentTimeMillis;
  if (decision === "post") {
    const snapshot = postSnapshot(row, (editedText ?? row.draft ?? "").slice(0, RECIPE_DRAFT_MAX));
    if (!(yield* store.approvePost(row, from, snapshot, now))) return false;
    yield* sendPosting(store, relay, row, snapshot);
    return true;
  }
  const draftOnRelay = row.ask !== null && (yield* store.relayDraft(row));
  const next = draftOnRelay ? "discarding" : "discarded";
  if (!(yield* store.move(row, [from], next, now))) return false;
  if (next === "discarding") {
    yield* finishRelayDraft(store, relay, row, "discard").pipe(Effect.ignore);
  } else yield* endAsk(relay, row, "discarded");
  return true;
});

/** The owner answers "Run <recipe>?": Run lets the run start, Skip refuses its delivery. */
export const settleOk = Effect.fn("RecipeRuns.settleOk")(function* (
  store: RunStore,
  relay: RelayEnrolment,
  delivery: string,
  decision: "run" | "skip",
) {
  const row = yield* store.get(relay.origin, delivery);
  if (!row || row.state !== "awaiting_ok") return false;
  const now = yield* Clock.currentTimeMillis;
  const won = yield* store.move(
    row,
    ["awaiting_ok"],
    decision === "run" ? "queued" : "skipped",
    now,
    decision === "skip" ? { reason: "skipped" } : {},
  );
  if (won && decision === "skip") yield* refuseDelivery(relay, row, "skipped");
  return won;
});

export const makeRecipeRuns = Effect.fn("RecipeRuns.make")(function* <PE>(
  /** The relay of the company a project belongs to now, read at the moment a run would start. */
  projectRelay: (projectId: ProjectId) => Effect.Effect<string | null | undefined, PE>,
  /** The model this machine picked when it accepted an ask by rule, if it picked one. */
  chosenFor: (origin: string, askId: string) => Effect.Effect<ModelSelection | undefined>,
  contextPorts?: {
    readonly load: (input: {
      relay: RelayEnrolment;
      thread: ThreadId;
      project: ProjectId;
      context: RecipeContext | undefined;
    }) => Effect.Effect<unknown, Effect.Error<ReturnType<typeof loadRecipeRunContext>>>;
    readonly approver?: (
      row: RunRow,
      target: NonNullable<RecipeContext["approvalTo"]>,
    ) => Effect.Effect<ThreadId | undefined>;
    readonly report: (input: {
      row: RunRow;
      target: NonNullable<RecipeContext["reportTo"]>;
      text: string;
    }) => Effect.Effect<void, Effect.Error<ReturnType<typeof writeRecipeReport>>>;
  },
) {
  const store = yield* makeRecipeRunStore;
  const recipes = yield* makeRecipes;
  const threads = yield* ThreadManagementService;
  const originals = yield* HeldOriginals;
  // The services that choose a model for a new chat, read once so a run needs nothing more later.
  const modelContext = yield* Effect.context<
    ServerSettingsService | ProviderRegistry | ProjectService
  >();

  /** One run's first turn: the recipe's words as the brief, the lane's words as quoted data. */
  const firstTurn = (
    d: ChatDelivery,
    recipe: RecipeRow,
    context: RecipeContext | undefined,
    references: unknown,
  ) => {
    const conditions = recipeChecks(recipe);
    const brief =
      recipe.instructions +
      "\n\nReturn what to post as the result of this run. Set keep to true, with a keepReason, to hold the result back for your owner instead of posting it." +
      (conditions === ""
        ? ""
        : "\nHold the result back too when any of these applies: " + conditions);
    return laneDeliveryText(
      d,
      brief +
        (context?.reportTo
          ? "\nInclude a short private report covering finished results, blockers, decisions, or effects on other projects. Put it in report, separate from the result for this lane."
          : ""),
      laneNonce(),
      "recipe",
      references,
    );
  };

  const canStart = Effect.fn("RecipeRuns.canStart")(function* (recipe: RecipeRow, now: number) {
    return (
      (yield* store.active(recipe.origin, recipe.id)) < recipe.max_concurrent &&
      (yield* store.startedSince(recipe.origin, recipe.id, now - HOUR_MS)) < recipe.max_per_hour
    );
  });

  /** "started"; "wait" (the guard, a read that failed, or a limit); "refuse" (the project left). */
  const start = Effect.fn("RecipeRuns.start")(function* (
    relay: RelayEnrolment,
    row: RunRow,
    recipe: RecipeRow,
    d: ChatDelivery,
  ) {
    const project = ProjectId.make(recipe.project_id);
    // The project must still belong to the company whose lane invoked this recipe.
    const home = yield* Effect.result(projectRelay(project));
    if (home._tag === "Failure") return "wait" as const;
    if (home.success !== relay.origin) return "refuse" as const;
    const threadId = recipeThreadId(relay.origin, row.delivery);
    // The account a budget picked when it accepted the ask by rule decides the model; else the recipe's own.
    const picked = row.ask === null ? undefined : yield* chosenFor(relay.origin, row.ask);
    const chosen: ModelSelection | undefined =
      picked ??
      (recipe.model_instance && recipe.model
        ? ({ instanceId: recipe.model_instance, model: recipe.model } as ModelSelection)
        : undefined);
    const selected = yield* modelForNewThread(project, chosen).pipe(
      Effect.provideContext(modelContext),
      Effect.orElseSucceed(() => undefined),
    );
    if (!selected) return "wait" as const;
    const { modelSelection } = selected;
    // The usage guard keeps a run from starting; the delivery stays pending inside its window.
    if ((yield* (yield* UsageGuard).holds(project, modelSelection)) !== undefined)
      return "wait" as const;
    const create = CommandId.make("create-" + threadId);
    if (!(yield* threads.hasReceipt(create)))
      yield* threads.dispatch({
        type: "thread.create",
        commandId: create,
        threadId,
        projectId: project,
        title: "Recipe " + recipe.name,
        modelSelection,
        // Every tool call waits for its owner's approval (see approvals.ts).
        runtimeMode: "approval-required",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "agent",
        creationSource: "server",
      });
    // The relay's turn, never the person's: the same message id mark as a lane wake.
    const key = laneWakeKey(relay.origin, row.handle, row.delivery);
    const context = yield* store.snapshot(row, recipeContext(recipe));
    const references =
      contextPorts && !(yield* threads.hasReceipt(CommandId.make(key)))
        ? yield* contextPorts.load({ relay, thread: threadId, project, context })
        : undefined;
    const sent = yield* threads.sendToThread({
      threadId,
      projectId: project,
      commandId: CommandId.make(key),
      messageId: MessageId.make(key),
      modelSelection,
      text: firstTurn(d, recipe, context, references),
      attachments: [],
      mode: "queue",
      outputSchema: RECIPE_RESULT_SCHEMA,
      createdBy: "agent",
      creationSource: "server",
    });
    const now = yield* Clock.currentTimeMillis;
    yield* store.move(row, ["queued"], "running", now, {
      thread: threadId,
      run: sent.run.id,
      started: now,
    });
    return "started" as const;
  });

  /**
   * One pending delivery for a recipe handle. "consume": the run is saved as running (or past that), so
   * the delivery may be consumed. "done": refused. "wait": left pending, inside its window.
   */
  const invoke = Effect.fn("RecipeRuns.invoke")(function* <E1, E2>(
    relay: RelayEnrolment,
    pending: ChatDelivery,
    refuse: (reason: string) => Effect.Effect<void, E1>,
    claim: Effect.Effect<ChatDelivery, E2>,
  ) {
    const now = yield* Clock.currentTimeMillis;
    const saved = yield* store.get(relay.origin, pending.id);
    if (saved && saved.state !== "queued" && saved.state !== "awaiting_ok") {
      if (saved.thread !== null) return "consume" as const;
      // Refused or ended before it started: the refusal may not have reached the relay.
      yield* refuse(saved.reason ?? "not_run").pipe(Effect.ignore);
      return "done" as const;
    }
    const recipe = yield* recipes.byHandle(relay.origin, pending.handleId);
    if (!recipe) {
      if (saved)
        yield* store.move(saved, ["queued", "awaiting_ok"], "failed", now, {
          reason: "recipe_gone",
        });
      yield* refuse("recipe_gone");
      return "done" as const;
    }
    const created = Date.parse(pending.message.createdAt);
    const window = saved?.window_ms ?? recipe.start_window_minutes * 60_000;
    if (
      !Number.isFinite(created) ||
      now - created > window ||
      Date.parse(pending.expiresAt) <= now
    ) {
      if (saved)
        yield* store.move(saved, ["queued", "awaiting_ok"], "expired", now, {
          reason: "start_window",
        });
      yield* refuse("start_window_passed");
      return "done" as const;
    }
    if (!pending.wakes) return "wait" as const;
    // A run that waits for the owner's OK is left alone until they answer.
    if (saved?.state === "awaiting_ok") return "wait" as const;
    // Without an OK step a run takes a slot now, so a busy recipe is not even claimed.
    if (!saved && recipe.ok_before_run !== 1 && !(yield* canStart(recipe, now)))
      return "wait" as const;
    if (saved && !(yield* canStart(recipe, now))) return "wait" as const;
    const d = yield* claim;
    if (
      d.id !== pending.id ||
      d.handleId !== pending.handleId ||
      d.message.lane !== "agents" ||
      d.message.author.kind === "system" ||
      d.message.deleted ||
      (d.reason !== "mention" && d.reason !== "ask")
    ) {
      yield* refuse("message_unavailable");
      return "done" as const;
    }
    const row: RunRow = saved ?? {
      origin: relay.origin,
      delivery: d.id,
      handle: d.handleId,
      recipe: recipe.id,
      name: recipe.name,
      conversation: d.message.conversationId,
      root: d.message.threadRootId ?? d.message.id,
      message: d.message.id,
      ask: d.reason === "ask" && d.message.ask ? d.message.ask.id : null,
      state: recipe.ok_before_run === 1 ? "awaiting_ok" : "queued",
      created,
      expires: Date.parse(d.expiresAt),
      window_ms: window,
      invoker:
        d.message.author.kind === "person"
          ? d.message.author.login
          : d.message.author.kind === "agent"
            ? d.message.author.handle
            : null,
      invocation: invocationExcerpt(
        d.reason === "ask" && d.message.ask ? d.message.ask.question : d.message.text,
      ),
      project: recipe.project_id,
      posting:
        recipe.posting === "keep" || recipe.posting === "orchestrator" ? recipe.posting : "now",
      thread: null,
      run: null,
      started: null,
      attempts: 0,
      reason: null,
      draft: null,
    };
    if (!saved) yield* store.insert(row, now, row.ask !== null && d.message.ask?.mode === "draft");
    if (row.state === "awaiting_ok") return "wait" as const;
    const outcome = yield* start(relay, row, recipe, d).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not start a recipe run", cause).pipe(Effect.as("wait" as const)),
      ),
    );
    if (outcome === "refuse") {
      yield* store.move(row, ["queued"], "failed", now, { reason: "project_moved" });
      yield* refuse("project_moved");
      return "done" as const;
    }
    return outcome === "started" ? ("consume" as const) : ("wait" as const);
  });

  const reportFinished = Effect.fn("RecipeRuns.reportFinished")(function* (
    row: RunRow,
    text: string,
  ) {
    if (!contextPorts) return;
    const context = yield* store.configuration(row);
    if (context?.reportTo) yield* contextPorts.report({ row, target: context.reportTo, text });
  });

  /** Stops a run for good: its chat stopped, then the ask ends and a line says why. */
  const stopped = Effect.fn("RecipeRuns.stopped")(function* (
    relay: RelayEnrolment,
    row: RunRow,
    now: number,
  ) {
    yield* reportFinished(row, "The recipe run took too long and was stopped.");
    yield* endAsk(relay, row, "timed_out");
    yield* store.move(row, ["stopping"], "failed", now, { reason: "timed_out" });
  });

  /** A run being stopped: terminal only once it has really stopped; a failed interrupt is retried. */
  const settleStopping = Effect.fn("RecipeRuns.settleStopping")(function* (
    relay: RelayEnrolment,
    row: RunRow,
    run: { readonly id: RunId } | undefined,
    now: number,
  ) {
    if (run !== undefined) {
      const interrupted = yield* threads
        .interruptThread({
          threadId: ThreadId.make(row.thread ?? ""),
          projectId: ProjectId.make(row.project),
          runId: run.id,
          commandId: CommandId.make("stop-recipe:" + row.delivery),
        })
        .pipe(Effect.result);
      if (interrupted._tag === "Failure")
        yield* Effect.logWarning("Could not stop a recipe run yet", interrupted.failure);
      return;
    }
    yield* stopped(relay, row, now);
  });

  const reviewDestination = Effect.fn("RecipeRuns.reviewDestination")(function* (row: RunRow) {
    if (row.posting !== "orchestrator" || (row.ask !== null && (yield* store.relayDraft(row)))) {
      return "kept" as const;
    }
    const target = (yield* store.configuration(row))?.approvalTo;
    const approver =
      target && contextPorts?.approver && (yield* contextPorts.approver(row, target));
    return approver ? ("reviewing" as const) : ("kept" as const);
  });

  /** A run in motion: settled once, by the move that changes its state. */
  const finish = Effect.fn("RecipeRuns.finish")(function* (relay: RelayEnrolment, row: RunRow) {
    const now = yield* Clock.currentTimeMillis;
    if (row.state === "posting_approved") return yield* sendPosting(store, relay, row);
    if (row.state === "posting") {
      yield* store.move(row, ["posting"], "kept", now, { reason: "kept_for_person" });
      return;
    }
    if (row.state === "reviewing") {
      if ((yield* reviewDestination(row)) === "kept")
        yield* store.move(row, ["reviewing"], "kept", now);
      return;
    }
    if (row.state === "drafting")
      return yield* finishRelayDraft(store, relay, row, "stage", yield* reviewDestination(row));
    if (row.state === "discarding") return yield* finishRelayDraft(store, relay, row, "discard");
    const thread = ThreadId.make(row.thread ?? "");
    const run = (yield* threads.getThreadRecords(thread, ["runs"], {
      runIds: [RunId.make(row.run ?? "")],
    })).runs[0];
    const ended = run === undefined || !live.has(run.status);
    if (row.state === "stopping")
      return yield* settleStopping(relay, row, ended ? undefined : run, now);
    if (!ended) {
      if (now - row.created < RECIPE_RUN_MAX_MS) return;
      if (yield* store.move(row, ["running"], "stopping", now, { reason: "timed_out" }))
        yield* settleStopping(relay, row, run, now);
      return;
    }
    const returned = run === undefined ? null : originals.runOutput(run);
    const output = returned?.kept ? Option.getOrUndefined(decodeResult(returned.value)) : undefined;
    yield* reportFinished(
      row,
      output?.report?.trim() ||
        output?.result?.trim() ||
        (returned?.kept === false ? OUTPUT_NOT_KEPT : "The recipe run ended without a result."),
    );
    if (!output || failed.has(run?.status ?? "failed")) {
      if (yield* store.move(row, ["running"], "failed", now, { reason: "no_result" })) {
        yield* endAsk(relay, row, "no_result");
      }
      return;
    }
    const draft = output.result.slice(0, RECIPE_DRAFT_MAX);
    const relayDraft = row.ask !== null && (yield* store.relayDraft(row));
    if (
      !relayDraft &&
      row.posting === "now" &&
      !output.keep &&
      !(yield* toolAsksFirst(
        { tool: "banneret_recipe_approval" },
        { threadId: thread, projectId: row.project, relayOrigin: row.origin },
      ))
    ) {
      const scanner = yield* relay.secretScanner.pipe(Effect.option);
      if (Option.isSome(scanner) && !scanner.value.has({ text: draft })) {
        const snapshot = postSnapshot(row, draft);
        if (yield* store.approvePost(row, "running", snapshot, now))
          yield* sendPosting(store, relay, row, snapshot);
        return;
      }
    }
    const destination = yield* reviewDestination(row);
    const won = yield* store.move(row, ["running"], relayDraft ? "drafting" : destination, now, {
      draft,
      reason: output.keep
        ? (output.keepReason ?? "kept_by_run")
        : row.posting === "now"
          ? "kept_for_person"
          : "kept_by_rule",
    });
    if (won && relayDraft)
      yield* finishRelayDraft(store, relay, { ...row, draft }, "stage", destination);
  });

  const reconcile = Effect.fn("RecipeRuns.reconcile")(function* (relay: RelayEnrolment) {
    for (const row of yield* store.open(relay.origin)) {
      const now = yield* Clock.currentTimeMillis;
      // A run that has not started when its delivery or window ends is expired, and frees its slot.
      if (row.state === "queued" || row.state === "awaiting_ok") {
        if (now - row.created > row.window_ms || now >= row.expires) {
          if (
            yield* store.move(row, ["queued", "awaiting_ok"], "expired", now, {
              reason: now >= row.expires ? "delivery_expired" : "start_window",
            })
          )
            yield* refuseDelivery(relay, row, "start_window_passed");
        }
        continue;
      }
      if (row.thread === null || row.run === null) continue;
      yield* finish(relay, row).pipe(
        Effect.catchCause((cause) => Effect.logWarning("Could not settle a recipe run", cause)),
      );
    }
  });

  return { invoke, reconcile, store };
});
