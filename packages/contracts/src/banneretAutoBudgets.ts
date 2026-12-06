// Banneret Hub: the budgets that decide whether a question that matches an auto rule is accepted
// (PRD-ORCH-thread-header part K, R76 to R83). Everything here lives on the owner's machine: the relay learns
// only that this machine decides (`autoDecision: owner_machine`), never an account, a limit or a count.
import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";

import { EnvironmentAuthorizationError } from "./auth.ts";

export const BANNERET_AUTO_BUDGET_WS_METHODS = {
  get: "server.banneretAutoBudgets",
  set: "server.banneretAutoBudgetSet",
  waits: "server.banneretAskWaits",
} as const;

export const AUTO_BUDGET_MAX_ENTRIES = 12;
export const AUTO_BUDGET_MAX_OVERRIDES = 20;
export const AUTO_BUDGET_MAX_DAILY = 1000;

/** One provider account of the usage guard, on or off, usable "only while under N%". */
export const BudgetEntry = Schema.Struct({
  accountKey: Schema.String,
  on: Schema.Boolean,
  /** 0 to 100; absent means no limit of its own. */
  underPercent: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100 }))),
});
export type BudgetEntry = typeof BudgetEntry.Type;

/** The order is the fallback order. */
export const BudgetList = Schema.Array(BudgetEntry).check(
  Schema.isMaxLength(AUTO_BUDGET_MAX_ENTRIES),
);

/** A requester named by an auto rule: `person:<id>`, `agent:<handle id>` or `role:<id>`. */
export const BudgetRequester = Schema.String.check(Schema.isPattern(/^(person|agent|role):.{1,128}$/));

const DailyCap = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: AUTO_BUDGET_MAX_DAILY }));

/** A list and an optional daily cap of its own, standing in for the recipe's list for that requester. */
export const BudgetOverride = Schema.Struct({
  requester: BudgetRequester,
  accounts: BudgetList,
  dailyCap: Schema.optionalKey(DailyCap),
});
export type BudgetOverride = typeof BudgetOverride.Type;

export const RecipeBudget = Schema.Struct({
  recipeId: Schema.String,
  accounts: BudgetList,
  overrides: Schema.Array(BudgetOverride).check(Schema.isMaxLength(AUTO_BUDGET_MAX_OVERRIDES)),
});
export type RecipeBudget = typeof RecipeBudget.Type;

export const BanneretAutoBudgets = Schema.Struct({
  /** The most questions accepted by a rule in the owner's local day, or none. */
  dailyCap: Schema.optionalKey(DailyCap),
  /** Questions accepted by a rule today, overall and for each override (`recipeId/requester`). */
  today: Schema.Struct({
    overall: Schema.Int,
    overrides: Schema.Record(Schema.String, Schema.Int),
  }),
  recipes: Schema.Array(RecipeBudget),
});
export type BanneretAutoBudgets = typeof BanneretAutoBudgets.Type;

export const BanneretAutoBudgetsInput = Schema.Struct({ relayOrigin: Schema.String });

export const BanneretAutoBudgetSetInput = Schema.Union([
  Schema.Struct({
    relayOrigin: Schema.String,
    kind: Schema.Literal("dailyCap"),
    /** Null removes the cap. */
    cap: Schema.NullOr(DailyCap),
  }),
  Schema.Struct({
    relayOrigin: Schema.String,
    kind: Schema.Literal("recipe"),
    budget: RecipeBudget,
  }),
]);
export type BanneretAutoBudgetSetInput = typeof BanneretAutoBudgetSetInput.Type;

/** Why a question that matched a rule still waits for its owner's click. Read from this machine only. */
export const AUTO_WAIT_REASONS = [
  "no_account_on",
  "no_account_under_limit",
  "unreadable",
  "stopped",
  "no_model",
  "daily_cap",
] as const;
export const AskWait = Schema.Struct({
  askId: Schema.String,
  reason: Schema.Literals(AUTO_WAIT_REASONS),
});
export type AskWait = typeof AskWait.Type;

export class BanneretAutoBudgetError extends Schema.TaggedError<BanneretAutoBudgetError>()(
  "BanneretAutoBudgetError",
  {
    code: Schema.Literals(["not_person", "not_found", "invalid"]),
    message: Schema.String,
  },
) {}

const error = Schema.Union([BanneretAutoBudgetError, EnvironmentAuthorizationError]);

export const banneretAutoBudgetRpcs = [
  Rpc.make(BANNERET_AUTO_BUDGET_WS_METHODS.get, {
    payload: BanneretAutoBudgetsInput,
    success: BanneretAutoBudgets,
    error,
  }),
  Rpc.make(BANNERET_AUTO_BUDGET_WS_METHODS.set, {
    payload: BanneretAutoBudgetSetInput,
    success: BanneretAutoBudgets,
    error,
  }),
  Rpc.make(BANNERET_AUTO_BUDGET_WS_METHODS.waits, {
    payload: BanneretAutoBudgetsInput,
    success: Schema.Array(AskWait),
    error,
  }),
] as const;
