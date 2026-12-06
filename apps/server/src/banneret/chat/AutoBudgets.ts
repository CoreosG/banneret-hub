// Banneret Hub: the budgets that decide a question that matched an auto rule (PRD-ORCH-thread-header part K,
// R76 to R83). With `autoDecision: owner_machine` the relay keeps such a question waiting, marked `ruleMatch`;
// this machine accepts it only when a budget allows, and otherwise leaves it for its owner's click with a reason
// kept here. Lists, overrides, caps, counts and reasons are local: the relay never hears an account or a limit.
import {
  BanneretAutoBudgetError,
  BANNERET_AUTO_BUDGET_WS_METHODS,
  type AskWait,
  type BanneretAutoBudgetSetInput,
  type BanneretAutoBudgets,
  type BudgetEntry,
  type ModelSelection,
  type RecipeBudget,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { firstUsableAccount, type BudgetLookup, type BudgetWait } from "../usageGuard/accounts.ts";
import type { Reading } from "../usageGuard/rules.ts";
import { makeRecipes } from "./Recipes.ts";

/** The owner's local day, as the day a cap counts in. */
export const localDay = (ms: number) => new Intl.DateTimeFormat("en-CA").format(ms);

export type AutoWait = BudgetWait | "daily_cap";
export type AutoPlan =
  | {
      readonly kind: "accept";
      /** The account and model the run uses; absent for an ask that runs where it always did. */
      readonly choice?: { readonly accountKey: string; readonly selection: ModelSelection };
    }
  | { readonly kind: "wait"; readonly reason: AutoWait };

export interface AutoCap {
  readonly scope: string;
  readonly cap: number | undefined;
  readonly count: number;
}

/** What the plan reads, already looked up, so each rule can be tested on its own. */
export type AutoPlanInput = {
  /** Every cap that applies (overall, and the override's), each with today's count. */
  readonly caps: ReadonlyArray<AutoCap>;
} & (
  | {
      /** A recipe with a list (its own or an override's): the first usable account, in order. */
      readonly mode: "list";
      readonly entries: ReadonlyArray<BudgetEntry>;
      readonly lookup: (accountKey: string) => BudgetLookup;
      readonly selectionFor: (accountKey: string) => ModelSelection | undefined;
    }
  | {
      /**
       * A recipe with no list runs on its own model and account within the usage guard (R78). A subscribed
       * agent also needs its usage readable, or nothing is accepted for it (R81).
       */
      readonly mode: "own";
      readonly requireReadable: boolean;
      readonly accountKey: string | undefined;
      readonly selection: ModelSelection | undefined;
      readonly reading: Reading;
      readonly stopped: boolean;
    }
);

/** The first reason an auto rule's question still waits, or how it is accepted. Caps come first. */
export const planAuto = (input: AutoPlanInput): AutoPlan => {
  if (input.caps.some(({ cap, count }) => cap !== undefined && count >= cap))
    return { kind: "wait", reason: "daily_cap" };
  if (input.mode === "own") {
    if (input.requireReadable && input.reading.kind !== "percent")
      return { kind: "wait", reason: "unreadable" };
    if (input.stopped) return { kind: "wait", reason: "stopped" };
    return {
      kind: "accept",
      ...(input.accountKey !== undefined &&
        input.selection !== undefined && {
          choice: { accountKey: input.accountKey, selection: input.selection },
        }),
    };
  }
  const pick = firstUsableAccount(input.entries, (accountKey) => ({
    ...input.lookup(accountKey),
    noModel: input.selectionFor(accountKey) === undefined,
  }));
  if (pick.kind === "wait_for_owner") return { kind: "wait", reason: pick.reason };
  const selection = input.selectionFor(pick.accountKey);
  return selection === undefined
    ? { kind: "wait", reason: "no_model" }
    : { kind: "accept", choice: { accountKey: pick.accountKey, selection } };
};

/** Precedence when several overrides name the requester: the person, then the agent, then the role. */
export const OVERRIDE_PRECEDENCE = ["person", "agent", "role"] as const;

interface ListRow {
  readonly recipe: string;
  readonly requester: string;
  readonly position: number;
  readonly account: string;
  readonly enabled: number;
  readonly under: number | null;
}

const entryOf = (row: ListRow): BudgetEntry => ({
  accountKey: row.account,
  on: row.enabled === 1,
  ...(row.under !== null && { underPercent: row.under }),
});

export const makeAutoBudgets = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS banneret_auto_caps (
    origin TEXT NOT NULL, recipe TEXT NOT NULL, requester TEXT NOT NULL, daily_cap INTEGER NOT NULL,
    PRIMARY KEY (origin, recipe, requester)
  )`.pipe(Effect.orDie);
  yield* sql`CREATE TABLE IF NOT EXISTS banneret_auto_lists (
    origin TEXT NOT NULL, recipe TEXT NOT NULL, requester TEXT NOT NULL, position INTEGER NOT NULL,
    account TEXT NOT NULL, enabled INTEGER NOT NULL, under INTEGER,
    PRIMARY KEY (origin, recipe, requester, position)
  )`.pipe(Effect.orDie);
  yield* sql`CREATE TABLE IF NOT EXISTS banneret_auto_overrides (
    origin TEXT NOT NULL, recipe TEXT NOT NULL, requester TEXT NOT NULL,
    PRIMARY KEY (origin, recipe, requester)
  )`.pipe(Effect.orDie);
  yield* sql`CREATE TABLE IF NOT EXISTS banneret_auto_counts (
    origin TEXT NOT NULL, day TEXT NOT NULL, scope TEXT NOT NULL, ask TEXT NOT NULL,
    PRIMARY KEY (origin, day, scope, ask)
  )`.pipe(Effect.orDie);
  yield* sql`CREATE TABLE IF NOT EXISTS banneret_auto_choice (
    origin TEXT NOT NULL, ask TEXT NOT NULL, instance TEXT NOT NULL, model TEXT NOT NULL,
    PRIMARY KEY (origin, ask)
  )`.pipe(Effect.orDie);
  yield* sql`CREATE TABLE IF NOT EXISTS banneret_ask_waits (
    origin TEXT NOT NULL, ask TEXT NOT NULL, reason TEXT NOT NULL, PRIMARY KEY (origin, ask)
  )`.pipe(Effect.orDie);
  const recipes = yield* makeRecipes;
  /** The overall cap is kept under the empty recipe and requester. */
  const OVERALL = { recipe: "", requester: "" } as const;

  const capOf = (origin: string, recipe: string, requester: string) =>
    sql<{ daily_cap: number }>`SELECT daily_cap FROM banneret_auto_caps
      WHERE origin = ${origin} AND recipe = ${recipe} AND requester = ${requester}`.pipe(
      Effect.orDie,
      Effect.map((rows) => rows[0]?.daily_cap),
    );
  const countOf = (origin: string, day: string, scope: string) =>
    sql<{ n: number }>`SELECT COUNT(*) AS n FROM banneret_auto_counts
      WHERE origin = ${origin} AND day = ${day} AND scope = ${scope}`.pipe(
      Effect.orDie,
      Effect.map((rows) => rows[0]?.n ?? 0),
    );
  const rowsOf = (origin: string, recipe: string) =>
    sql<ListRow>`SELECT recipe, requester, position, account, enabled, under FROM banneret_auto_lists
      WHERE origin = ${origin} AND recipe = ${recipe} ORDER BY requester, position`.pipe(Effect.orDie);

  const listFor = Effect.fn("AutoBudgets.listFor")(function* (
    origin: string,
    recipe: string,
    requester: string,
  ) {
    return (yield* rowsOf(origin, recipe)).filter((r) => r.requester === requester).map(entryOf);
  });
  const overridesOf = Effect.fn("AutoBudgets.overridesOf")(function* (origin: string, recipe: string) {
    const rows = yield* rowsOf(origin, recipe);
    const caps = yield* sql<{ requester: string; daily_cap: number }>`SELECT requester, daily_cap
      FROM banneret_auto_caps WHERE origin = ${origin} AND recipe = ${recipe}`.pipe(Effect.orDie);
    const named = yield* sql<{ requester: string }>`SELECT requester FROM banneret_auto_overrides
      WHERE origin = ${origin} AND recipe = ${recipe}`.pipe(Effect.orDie);
    const requesters = new Set([
      ...named.map((r) => r.requester),
      ...rows.filter((r) => r.requester !== "").map((r) => r.requester),
      ...caps.map((c) => c.requester),
    ]);
    return [...requesters].toSorted().map((requester) => {
      const cap = caps.find((c) => c.requester === requester)?.daily_cap;
      return {
        requester,
        accounts: rows.filter((r) => r.requester === requester).map(entryOf),
        ...(cap !== undefined && { dailyCap: cap }),
      };
    });
  });

  const budgets = Effect.fn("AutoBudgets.budgets")(function* (origin: string, now: number) {
    const day = localDay(now);
    const overall = yield* capOf(origin, OVERALL.recipe, OVERALL.requester);
    const out: RecipeBudget[] = [];
    const overrides: Record<string, number> = {};
    for (const recipe of yield* recipes.list(origin)) {
      const overridesList = yield* overridesOf(origin, recipe.id);
      for (const o of overridesList)
        overrides[recipe.id + "/" + o.requester] = yield* countOf(
          origin,
          day,
          recipe.id + "/" + o.requester,
        );
      out.push({
        recipeId: recipe.id,
        accounts: yield* listFor(origin, recipe.id, ""),
        overrides: overridesList,
      });
    }
    return {
      ...(overall !== undefined && { dailyCap: overall }),
      today: { overall: yield* countOf(origin, day, "overall"), overrides },
      recipes: out,
    } satisfies BanneretAutoBudgets;
  });

  const setCap = (origin: string, recipe: string, requester: string, cap: number | null) =>
    (cap === null
      ? sql`DELETE FROM banneret_auto_caps WHERE origin = ${origin} AND recipe = ${recipe} AND requester = ${requester}`
      : sql`INSERT OR REPLACE INTO banneret_auto_caps (origin, recipe, requester, daily_cap)
          VALUES (${origin}, ${recipe}, ${requester}, ${cap})`
    ).pipe(Effect.orDie, Effect.asVoid);

  /** Replaces a recipe's default list and its overrides in one transaction. */
  const setRecipe = Effect.fn("AutoBudgets.setRecipe")(function* (origin: string, budget: RecipeBudget) {
    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          yield* sql`DELETE FROM banneret_auto_lists WHERE origin = ${origin} AND recipe = ${budget.recipeId}`;
          yield* sql`DELETE FROM banneret_auto_caps WHERE origin = ${origin} AND recipe = ${budget.recipeId}`;
          yield* sql`DELETE FROM banneret_auto_overrides WHERE origin = ${origin} AND recipe = ${budget.recipeId}`;
          const put = (requester: string, entries: ReadonlyArray<BudgetEntry>) =>
            Effect.forEach(entries, (entry, position) =>
              sql`INSERT INTO banneret_auto_lists (origin, recipe, requester, position, account, enabled, under)
                VALUES (${origin}, ${budget.recipeId}, ${requester}, ${position}, ${entry.accountKey},
                  ${entry.on ? 1 : 0}, ${entry.underPercent ?? null})`,
            );
          yield* put("", budget.accounts);
          for (const o of budget.overrides) {
            yield* sql`INSERT INTO banneret_auto_overrides (origin, recipe, requester)
              VALUES (${origin}, ${budget.recipeId}, ${o.requester})`;
            yield* put(o.requester, o.accounts);
            if (o.dailyCap !== undefined)
              yield* sql`INSERT INTO banneret_auto_caps (origin, recipe, requester, daily_cap)
                VALUES (${origin}, ${budget.recipeId}, ${o.requester}, ${o.dailyCap})`;
          }
        }),
      )
      .pipe(Effect.orDie);
  });

  /** A deleted recipe leaves no list or cap behind. */
  const clearRecipe = Effect.fn("AutoBudgets.clearRecipe")(function* (origin: string, recipe: string) {
    yield* sql`DELETE FROM banneret_auto_lists WHERE origin = ${origin} AND recipe = ${recipe}`;
    yield* sql`DELETE FROM banneret_auto_caps WHERE origin = ${origin} AND recipe = ${recipe}`;
    yield* sql`DELETE FROM banneret_auto_overrides WHERE origin = ${origin} AND recipe = ${recipe}`;
  }, Effect.orDie);

  /** Whether any budget source is set here, which is when this machine should decide (R82). */
  const hasSource = Effect.fn("AutoBudgets.hasSource")(function* (origin: string) {
    const lists = yield* sql<{ n: number }>`SELECT COUNT(*) AS n FROM banneret_auto_lists WHERE origin = ${origin}`;
    const caps = yield* sql<{ n: number }>`SELECT COUNT(*) AS n FROM banneret_auto_caps WHERE origin = ${origin}`;
    return (lists[0]?.n ?? 0) > 0 || (caps[0]?.n ?? 0) > 0;
  }, Effect.orDie);

  /** The caps that apply to a question, each with today's count. */
  const capsFor = Effect.fn("AutoBudgets.capsFor")(function* (
    origin: string,
    now: number,
    override?: { readonly recipe: string; readonly requester: string },
  ) {
    const day = localDay(now);
    const caps: AutoCap[] = [
      {
        scope: "overall",
        cap: yield* capOf(origin, OVERALL.recipe, OVERALL.requester),
        count: yield* countOf(origin, day, "overall"),
      },
    ];
    if (override) {
      const scope = override.recipe + "/" + override.requester;
      caps.push({
        scope,
        cap: yield* capOf(origin, override.recipe, override.requester),
        count: yield* countOf(origin, day, scope),
      });
    }
    return caps;
  });

  /**
   * Counts one accepted question against its caps, once: the ask id keys each row, so a retry or a second pass
   * never counts it twice. Called only after the relay accepted it.
   */
  const countAccepted = (origin: string, now: number, ask: string, scopes: ReadonlyArray<string>) =>
    Effect.forEach(scopes, (scope) =>
      sql`INSERT OR IGNORE INTO banneret_auto_counts (origin, day, scope, ask)
        VALUES (${origin}, ${localDay(now)}, ${scope}, ${ask})`.pipe(Effect.orDie),
    ).pipe(Effect.asVoid);

  const choose = (origin: string, ask: string, selection: ModelSelection) =>
    sql`INSERT OR REPLACE INTO banneret_auto_choice (origin, ask, instance, model)
      VALUES (${origin}, ${ask}, ${selection.instanceId}, ${selection.model})`.pipe(
      Effect.orDie,
      Effect.asVoid,
    );
  /** The model the owner's machine picked when it accepted this ask, if it picked one. */
  const choiceOf = (origin: string, ask: string) =>
    sql<{ instance: string; model: string }>`SELECT instance, model FROM banneret_auto_choice
      WHERE origin = ${origin} AND ask = ${ask}`.pipe(
      Effect.orDie,
      Effect.map((rows) =>
        rows[0] === undefined
          ? undefined
          : ({ instanceId: rows[0].instance, model: rows[0].model } as ModelSelection),
      ),
    );

  const setWait = (origin: string, ask: string, reason: AutoWait) =>
    sql`INSERT OR REPLACE INTO banneret_ask_waits (origin, ask, reason) VALUES (${origin}, ${ask}, ${reason})`.pipe(
      Effect.orDie,
      Effect.asVoid,
    );
  const clearWait = (origin: string, ask: string) =>
    sql`DELETE FROM banneret_ask_waits WHERE origin = ${origin} AND ask = ${ask}`.pipe(
      Effect.orDie,
      Effect.asVoid,
    );
  const waits = (origin: string) =>
    sql<{ ask: string; reason: AskWait["reason"] }>`SELECT ask, reason FROM banneret_ask_waits WHERE origin = ${origin}`.pipe(
      Effect.orDie,
      Effect.map((rows) => rows.map((r): AskWait => ({ askId: r.ask, reason: r.reason }))),
    );

  return {
    budgets,
    setCap,
    setRecipe,
    clearRecipe,
    listFor,
    overridesOf,
    hasSource,
    capsFor,
    countAccepted,
    choose,
    choiceOf,
    setWait,
    clearWait,
    waits,
  };
});
export type AutoBudgetStore = Effect.Success<typeof makeAutoBudgets>;

/** Only a person reads or writes a budget, checked on the server. */
export const autoBudgetRpcHandlers = Effect.fn("BanneretAutoBudgets.rpcHandlers")(function* (
  personSession: Effect.Effect<boolean>,
) {
  const store = yield* makeAutoBudgets;
  const recipes = yield* makeRecipes;
  const person = Effect.flatMap(personSession, (isPerson) =>
    isPerson
      ? Effect.void
      : Effect.fail(
          new BanneretAutoBudgetError({
            code: "not_person",
            message: "Only a person can read or change a budget, from the Hub.",
          }),
        ),
  );
  const M = BANNERET_AUTO_BUDGET_WS_METHODS;
  const now = Clock.currentTimeMillis;
  return {
    [M.get]: Effect.fn("BanneretAutoBudgets.get")(function* (input: { relayOrigin: string }) {
      yield* person;
      return yield* store.budgets(input.relayOrigin, yield* now);
    }),
    [M.waits]: Effect.fn("BanneretAutoBudgets.waits")(function* (input: { relayOrigin: string }) {
      yield* person;
      return yield* store.waits(input.relayOrigin);
    }),
    [M.set]: Effect.fn("BanneretAutoBudgets.set")(function* (input: BanneretAutoBudgetSetInput) {
      yield* person;
      if (input.kind === "dailyCap") {
        yield* store.setCap(input.relayOrigin, "", "", input.cap);
      } else {
        if (!(yield* recipes.get(input.relayOrigin, input.budget.recipeId)))
          return yield* new BanneretAutoBudgetError({
            code: "not_found",
            message: "That recipe is gone.",
          });
        // Each account appears once in a list, so its place in the order is the only thing it has.
        for (const entries of [input.budget.accounts, ...input.budget.overrides.map((o) => o.accounts)])
          if (new Set(entries.map((e) => e.accountKey)).size !== entries.length)
            return yield* new BanneretAutoBudgetError({
              code: "invalid",
              message: "An account is listed twice.",
            });
        if (new Set(input.budget.overrides.map((o) => o.requester)).size !== input.budget.overrides.length)
          return yield* new BanneretAutoBudgetError({
            code: "invalid",
            message: "A requester has two overrides.",
          });
        yield* store.setRecipe(input.relayOrigin, input.budget);
      }
      return yield* store.budgets(input.relayOrigin, yield* now);
    }),
  };
});
