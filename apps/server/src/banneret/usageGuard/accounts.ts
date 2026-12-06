// Banneret Hub: which of an ordered list of accounts a run may use. Recipes' auto-accept budgets
// (part K) call this; the guard itself does not.
import type { Reading } from "./rules.ts";

export interface BudgetEntry {
  readonly accountKey: string;
  readonly on: boolean;
  /** "Only while under N%": usable while the used percent is below it. */
  readonly underPercent?: number;
}
export type BudgetSkip = "off" | "unreadable" | "stopped" | "over_limit" | "no_model";
export type BudgetWait =
  | "no_account_on"
  | "unreadable"
  | "stopped"
  | "no_account_under_limit"
  | "no_model";
export interface BudgetLookup {
  readonly reading: Reading;
  readonly stopped: boolean;
  /** No model can run on this account: the recipe's is on another provider and it has no saved fallback. */
  readonly noModel?: boolean;
}
export type BudgetPick =
  | {
      readonly kind: "use";
      readonly accountKey: string;
      readonly skipped: ReadonlyArray<{ accountKey: string; reason: BudgetSkip }>;
    }
  | {
      readonly kind: "wait_for_owner";
      readonly reason: BudgetWait;
      readonly skipped: ReadonlyArray<{ accountKey: string; reason: BudgetSkip }>;
    };

/**
 * The first entry that is on, whose usage can be read, that the guard has not stopped and that is
 * under its limit. When none qualifies the ask waits for its owner.
 */
export function firstUsableAccount(
  entries: ReadonlyArray<BudgetEntry>,
  lookup: (accountKey: string) => BudgetLookup,
): BudgetPick {
  const skipped: Array<{ accountKey: string; reason: BudgetSkip }> = [];
  for (const entry of entries) {
    const skip = (reason: BudgetSkip) => skipped.push({ accountKey: entry.accountKey, reason });
    if (!entry.on) {
      skip("off");
      continue;
    }
    const { reading, stopped, noModel } = lookup(entry.accountKey);
    if (noModel === true) {
      skip("no_model");
      continue;
    }
    if (reading.kind !== "percent") {
      skip("unreadable");
      continue;
    }
    if (stopped) {
      skip("stopped");
      continue;
    }
    if (entry.underPercent !== undefined && !(reading.percent < entry.underPercent)) {
      skip("over_limit");
      continue;
    }
    return { kind: "use", accountKey: entry.accountKey, skipped };
  }
  const reasons = new Set(skipped.filter(({ reason }) => reason !== "off").map((s) => s.reason));
  const only = reasons.size === 1 ? [...reasons][0] : undefined;
  const reason: BudgetWait = skipped.every(({ reason: why }) => why === "off")
    ? "no_account_on"
    : only === "unreadable" || only === "stopped" || only === "no_model"
      ? only
      : "no_account_under_limit";
  return { kind: "wait_for_owner", reason, skipped };
}
