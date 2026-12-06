// Banneret Hub: the runs of recipes (PRD-ORCH-thread-header R63 to R67, R84 to R87). A lane delivery for a
// recipe handle starts one run: a new chat in the recipe's project, with the recipe's instructions as the brief
// and the lane's words as quoted data. The run returns its result as data and the Hub posts it, once, in the
// reply thread of the invocation, as the recipe's handle. Everything about a run is kept here, so a restart
// resumes it and nothing is half applied.
//
// State of a run, kept per delivery (state | event | next, and what is done on the way):
//   (none)  | slot free, inside the start window     | queued   | row saved; the relay delivery stays unconsumed
//   queued  | chat created, first turn sent           | running  | thread and run saved, then the delivery is consumed
//   queued  | start window passed, never started      | expired  | the delivery is refused (the relay writes `not_delivered`)
//   running | result returned, posting `now`, no hold | posted   | one post with a key made from the delivery
//   running | result returned, posting `keep` or kept | kept     | the result waits on this machine for the owner
//   running | ended with no result, failed or too long | failed   | a line says so; an ask ends unanswered
//   kept    | owner posts / owner discards             | posted / discarded
// A post that crashes before the row is updated is repeated with the same key, which the relay answers
// with the first message.
import {
  type ChatDelivery,
  CommandId,
  MessageId,
  ProjectId,
  RunId,
  ThreadId,
  type BanneretRecipeRun,
  type ModelSelection,
} from "@t3tools/contracts";
// @effect-diagnostics nodeBuiltinImport:off - a stable synchronous hash for ids made from a delivery.
import * as NodeCrypto from "node:crypto";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import {
  ThreadManagementService,
  type ThreadManagementServiceShape,
} from "../../orchestration-v2/ThreadManagementService.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import { ProviderRegistry } from "../../provider/ProviderRegistry.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { UsageGuard } from "../usageGuard/Guard.ts";
import { modelForNewThread } from "../Orchestrator.ts";
import type { RelayEnrolment } from "../relay/Enrolment.ts";
import { runReceipt } from "./AnswerTurn.ts";
import { laneDeliveryText, laneNonce } from "./LaneText.ts";
import { laneWakeKey } from "./LaneWake.ts";
import { makeRecipes, recipeChecks, type RecipeRow } from "./Recipes.ts";

const live = new Set(["preparing", "queued", "starting", "running", "waiting"]);
const failed = new Set(["failed", "cancelled", "interrupted", "stopped"]);

/** A run that has not ended by now is stopped and failed. */
export const RECIPE_RUN_MAX_MS = 30 * 60_000;
const RESULT_MAX = 4000;

/** What a run returns as data; the Hub posts `result` unless the run or the recipe keeps it. */
export const RECIPE_RESULT_SCHEMA = {
  type: "object",
  properties: {
    result: { type: "string", description: "What to post in the lane, in plain words." },
    keep: {
      type: "boolean",
      description: "true to keep the result back and ask the owner before anything posts.",
    },
    keepReason: { type: "string", description: "Why it is kept, when keep is true." },
  },
  required: ["result", "keep"],
  additionalProperties: false,
} as const;
const decodeResult = Schema.decodeUnknownOption(
  Schema.Struct({
    result: Schema.String,
    keep: Schema.Boolean,
    keepReason: Schema.optionalKey(Schema.String),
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
  readonly project: string;
  readonly posting: "now" | "keep";
  readonly thread: string | null;
  readonly run: string | null;
  readonly reason: string | null;
  readonly draft: string | null;
}

export const recipeRunId = (origin: string, delivery: string) =>
  NodeCrypto.createHash("sha256")
    .update(origin + "/" + delivery)
    .digest("hex")
    .slice(0, 32);
export const recipeThreadId = (origin: string, delivery: string) =>
  ThreadId.make("recipe-run-" + recipeRunId(origin, delivery));

export const makeRecipeRunStore = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS banneret_recipe_runs (
    origin TEXT NOT NULL, delivery TEXT NOT NULL, handle TEXT NOT NULL, recipe TEXT NOT NULL,
    name TEXT NOT NULL, conversation TEXT NOT NULL, root TEXT NOT NULL, message TEXT NOT NULL,
    ask TEXT, state TEXT NOT NULL, created INTEGER NOT NULL, project TEXT NOT NULL,
    posting TEXT NOT NULL, thread TEXT, run TEXT, reason TEXT, draft TEXT, updated INTEGER NOT NULL,
    PRIMARY KEY (origin, delivery)
  )`.pipe(Effect.orDie);
  const get = (origin: string, delivery: string) =>
    sql<RunRow>`SELECT * FROM banneret_recipe_runs WHERE origin = ${origin} AND delivery = ${delivery}`.pipe(
      Effect.orDie,
      Effect.map((rows) => rows[0]),
    );
  return {
    get,
    list: (origin: string, recipe?: string) =>
      (recipe === undefined
        ? sql<RunRow>`SELECT * FROM banneret_recipe_runs WHERE origin = ${origin} ORDER BY created DESC LIMIT 200`
        : sql<RunRow>`SELECT * FROM banneret_recipe_runs WHERE origin = ${origin} AND recipe = ${recipe} ORDER BY created DESC LIMIT 200`
      ).pipe(Effect.orDie),
    /** Runs that hold a slot of their recipe. */
    active: (origin: string, recipe: string) =>
      sql<{ n: number }>`SELECT COUNT(*) AS n FROM banneret_recipe_runs
        WHERE origin = ${origin} AND recipe = ${recipe} AND state IN ('queued', 'running')`.pipe(
        Effect.orDie,
        Effect.map((rows) => rows[0]?.n ?? 0),
      ),
    running: (origin: string) =>
      sql<RunRow>`SELECT * FROM banneret_recipe_runs WHERE origin = ${origin} AND state IN ('queued', 'running')`.pipe(
        Effect.orDie,
      ),
    insert: (row: Omit<RunRow, "thread" | "run" | "reason" | "draft">, now: number) =>
      sql`INSERT OR IGNORE INTO banneret_recipe_runs
        (origin, delivery, handle, recipe, name, conversation, root, message, ask, state, created, project, posting, updated)
        VALUES (${row.origin}, ${row.delivery}, ${row.handle}, ${row.recipe}, ${row.name}, ${row.conversation},
          ${row.root}, ${row.message}, ${row.ask}, ${row.state}, ${row.created}, ${row.project}, ${row.posting}, ${now})`.pipe(
        Effect.orDie,
        Effect.asVoid,
      ),
    /** Moves a run to its next state only from the states the table allows. */
    move: (
      row: Pick<RunRow, "origin" | "delivery">,
      from: ReadonlyArray<RunRow["state"]>,
      to: RunRow["state"],
      now: number,
      fields: Partial<Pick<RunRow, "thread" | "run" | "reason" | "draft">> = {},
    ) =>
      sql`UPDATE banneret_recipe_runs SET state = ${to}, updated = ${now},
          thread = COALESCE(${fields.thread ?? null}, thread), run = COALESCE(${fields.run ?? null}, run),
          reason = COALESCE(${fields.reason ?? null}, reason), draft = COALESCE(${fields.draft ?? null}, draft)
        WHERE origin = ${row.origin} AND delivery = ${row.delivery}
          AND state IN (${sql.in(from as string[])})`.pipe(Effect.orDie, Effect.asVoid),
  };
});
type RunStore = Effect.Success<typeof makeRecipeRunStore>;

export const toRecipeRun = (row: RunRow): BanneretRecipeRun => ({
  deliveryId: row.delivery,
  recipeId: row.recipe,
  state: row.state,
  conversationId: row.conversation,
  ...(row.thread !== null && { threadId: row.thread }),
  createdAt: DateTime.formatIso(DateTime.makeUnsafe(row.created)),
  ...(row.reason !== null && { reason: row.reason }),
  ...(row.draft !== null && { draft: row.draft }),
});

/**
 * Posts a run's result as the recipe's handle: the ask's answer when its ask is still open, else one
 * message in the reply thread of the invocation. The key comes from the delivery, so a repeat is the
 * same post. Fails with a message the owner can read when the relay refuses the text.
 */
const postResult = Effect.fn("RecipeRuns.post")(function* (
  relay: RelayEnrolment,
  row: RunRow,
  text: string,
  receipt?: unknown,
) {
  const body = text.slice(0, RESULT_MAX);
  if (row.ask !== null) {
    const answered = yield* relay
      .signedChat("POST", "asks/" + encodeURIComponent(row.ask) + "/answer", {
        asHandle: row.handle,
        text: body,
        ...(receipt !== undefined && { receipt }),
      })
      .pipe(
        Effect.as(true),
        // An ask that is closed or gone takes no answer: the result goes to the lane as a message.
        Effect.catchIf(
          (e) => e.code === "ask_closed" || e.code === "not_found" || e.code === "ask_expired",
          () => Effect.succeed(false),
        ),
      );
    if (answered) return;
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
      fields: [{ label: "Run", value: row.name + " · " + row.delivery.slice(-6) }],
      links: [],
    },
  });
});

/** A line in the invocation's thread, as the recipe, saying a run ended with nothing to post. */
const postLine = (relay: RelayEnrolment, row: RunRow, text: string) =>
  relay.signedChat("POST", "messages", {
    asHandle: row.handle,
    conversationId: row.conversation,
    threadRootId: row.root,
    key: "recipe-line-" + row.delivery,
    text,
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
          Effect.catchIf(
            (e) => e.code === "ask_closed" || e.code === "not_found" || e.code === "ask_expired",
            () => Effect.void,
          ),
          Effect.asVoid,
        );

/** The owner decides on a kept result: post it, or discard it. Nothing posts by itself. */
export const settleKept = Effect.fn("RecipeRuns.settleKept")(function* (
  store: RunStore,
  relay: RelayEnrolment,
  delivery: string,
  decision: "post" | "discard",
) {
  const row = yield* store.get(relay.origin, delivery);
  if (!row || row.state !== "kept") return false;
  const now = yield* Clock.currentTimeMillis;
  if (decision === "post") {
    yield* postResult(relay, row, row.draft ?? "");
    yield* store.move(row, ["kept"], "posted", now);
  } else {
    yield* endAsk(relay, row, "discarded");
    yield* store.move(row, ["kept"], "discarded", now);
  }
  return true;
});

export const makeRecipeRuns = Effect.gen(function* () {
  const store = yield* makeRecipeRunStore;
  const recipes = yield* makeRecipes;
  const threads = yield* ThreadManagementService;
  // The services that choose a model for a new chat, read once so a run needs nothing more later.
  const modelContext = yield* Effect.context<
    ServerSettingsService | ProviderRegistry | ProjectService
  >();

  /** One run's first turn: the recipe's words as the brief, the lane's words as quoted data. */
  const firstTurn = (d: ChatDelivery, recipe: RecipeRow) => {
    const conditions = recipeChecks(recipe);
    const brief =
      recipe.instructions +
      "\n\nReturn what to post as the result of this run. Set keep to true, with a keepReason, to hold the result back for your owner instead of posting it." +
      (conditions === "" ? "" : "\nHold the result back too when any of these applies: " + conditions);
    return laneDeliveryText(d, brief, laneNonce(), "recipe");
  };

  const start = Effect.fn("RecipeRuns.start")(function* (
    relay: RelayEnrolment,
    row: RunRow,
    recipe: RecipeRow,
    d: ChatDelivery,
  ) {
    const threadId = recipeThreadId(relay.origin, row.delivery);
    const project = ProjectId.make(recipe.project_id);
    const chosen: ModelSelection | undefined =
      recipe.model_instance && recipe.model
        ? ({ instanceId: recipe.model_instance, model: recipe.model } as ModelSelection)
        : undefined;
    const { modelSelection } = yield* modelForNewThread(project, chosen).pipe(
      Effect.provideContext(modelContext),
    );
    // The usage guard keeps a run from starting; the delivery stays pending inside its window.
    if ((yield* (yield* UsageGuard).holds(project, modelSelection)) !== undefined) return false;
    const create = CommandId.make("create-" + threadId);
    if (!(yield* threads.hasReceipt(create)))
      yield* threads.dispatch({
        type: "thread.create",
        commandId: create,
        threadId,
        projectId: project,
        title: "Recipe " + recipe.name,
        modelSelection,
        // Anything the run writes waits for its owner's approval.
        runtimeMode: "approval-required",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "agent",
        creationSource: "server",
      });
    // The relay's turn, never the person's: the same message id mark as a lane wake.
    const key = laneWakeKey(relay.origin, row.handle, row.delivery);
    const sent = yield* threads.sendToThread({
      threadId,
      projectId: project,
      commandId: CommandId.make(key),
      messageId: MessageId.make(key),
      modelSelection,
      text: firstTurn(d, recipe),
      attachments: [],
      mode: "queue",
      outputSchema: RECIPE_RESULT_SCHEMA,
      createdBy: "agent",
      creationSource: "server",
    });
    yield* store.move(row, ["queued"], "running", yield* Clock.currentTimeMillis, {
      thread: threadId,
      run: sent.run.id,
    });
    return true;
  });

  /**
   * One pending delivery for a recipe handle. Returns whether the delivery may now be consumed (the run
   * is saved as running) or has been refused; false leaves it pending for the next pass.
   */
  const invoke = Effect.fn("RecipeRuns.invoke")(function* <E1, E2>(
    relay: RelayEnrolment,
    pending: ChatDelivery,
    refuse: (reason: string) => Effect.Effect<void, E1>,
    claim: Effect.Effect<ChatDelivery, E2>,
  ) {
    const now = yield* Clock.currentTimeMillis;
    const saved = yield* store.get(relay.origin, pending.id);
    if (saved && saved.state !== "queued") return "consume" as const;
    const recipe = yield* recipes.byHandle(relay.origin, pending.handleId);
    if (!recipe) {
      yield* refuse("recipe_gone");
      return "done" as const;
    }
    const created = Date.parse(pending.message.createdAt);
    if (
      !Number.isFinite(created) ||
      now - created > recipe.start_window_minutes * 60_000 ||
      Date.parse(pending.expiresAt) <= now
    ) {
      if (saved) yield* store.move(saved, ["queued"], "expired", now, { reason: "start_window" });
      yield* refuse("start_window_passed");
      return "done" as const;
    }
    if (!pending.wakes) return "wait" as const;
    // Slots: this run counts once it is saved, so a replay never takes a second slot.
    if (!saved && (yield* store.active(relay.origin, recipe.id)) >= recipe.max_concurrent)
      return "wait" as const;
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
    const root = d.message.threadRootId ?? d.message.id;
    const row: RunRow = saved ?? {
      origin: relay.origin,
      delivery: d.id,
      handle: d.handleId,
      recipe: recipe.id,
      name: recipe.name,
      conversation: d.message.conversationId,
      root,
      message: d.message.id,
      ask: d.reason === "ask" && d.message.ask ? d.message.ask.id : null,
      state: "queued",
      created,
      project: recipe.project_id,
      posting: recipe.posting === "keep" ? "keep" : "now",
      thread: null,
      run: null,
      reason: null,
      draft: null,
    };
    if (!saved) yield* store.insert(row, now);
    const started = yield* start(relay, row, recipe, d).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not start a recipe run", cause).pipe(Effect.as(false)),
      ),
    );
    return started ? ("consume" as const) : ("wait" as const);
  });

  /** A run that ended: post it, keep it, or say it ended with nothing. Runs once per state change. */
  const finish = Effect.fn("RecipeRuns.finish")(function* (relay: RelayEnrolment, row: RunRow) {
    const now = yield* Clock.currentTimeMillis;
    const thread = ThreadId.make(row.thread ?? "");
    const run = (yield* threads.getThreadRecords(thread, ["runs"], {
      runIds: [RunId.make(row.run ?? "")],
    })).runs[0];
    const ended = run === undefined || !live.has(run.status);
    if (!ended) {
      if (now - row.created < RECIPE_RUN_MAX_MS) return;
      yield* threads
        .interruptThread({
          threadId: thread,
          projectId: ProjectId.make(row.project),
          runId: run.id,
          commandId: CommandId.make("stop-recipe:" + row.delivery),
        })
        .pipe(Effect.ignore);
      yield* endAsk(relay, row, "timed_out");
      yield* postLine(relay, row, row.name + "'s run took too long and was stopped.").pipe(
        Effect.ignore,
      );
      yield* store.move(row, ["running"], "failed", now, { reason: "timed_out" });
      return;
    }
    const output = run?.output && Option.getOrUndefined(decodeResult(run.output.value));
    if (!output || failed.has(run?.status ?? "failed")) {
      yield* endAsk(relay, row, "no_result");
      yield* postLine(relay, row, row.name + "'s run ended with no result.").pipe(Effect.ignore);
      yield* store.move(row, ["running"], "failed", now, { reason: "no_result" });
      return;
    }
    if (row.posting === "keep" || output.keep) {
      yield* store.move(row, ["running"], "kept", now, {
        draft: output.result.slice(0, RESULT_MAX),
        reason: output.keep ? (output.keepReason ?? "kept_by_run") : "kept_by_rule",
      });
      return;
    }
    const receipt = run && (yield* runReceipt(threads, run, row.handle));
    yield* postResult(relay, row, output.result, receipt).pipe(
      Effect.matchEffect({
        onSuccess: () => store.move(row, ["running"], "posted", now),
        // The relay refused the text (a secret, a limit): it waits for the owner instead of vanishing.
        onFailure: (e) =>
          store.move(row, ["running"], "kept", now, {
            draft: output.result.slice(0, RESULT_MAX),
            reason: "post_refused:" + (e.code ?? "error"),
          }),
      }),
    );
  });

  const reconcile = Effect.fn("RecipeRuns.reconcile")(function* (relay: RelayEnrolment) {
    for (const row of yield* store.running(relay.origin)) {
      if (row.state !== "running" || row.thread === null || row.run === null) continue;
      yield* finish(relay, row).pipe(
        Effect.catchCause((cause) => Effect.logWarning("Could not settle a recipe run", cause)),
      );
    }
  });

  return { invoke, reconcile, store };
});
