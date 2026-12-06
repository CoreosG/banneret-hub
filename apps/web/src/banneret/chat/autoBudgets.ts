// Banneret Hub: the budgets that decide an auto rule's questions, read and written on this machine through its
// server (part K). Only a person's session may call these. The relay never sees any of it.
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  BANNERET_AUTO_BUDGET_WS_METHODS,
  type AskWait,
  type BanneretAutoBudgetSetInput,
  type BanneretAutoBudgets,
  type RecipeBudget,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";

import { connectionAtomRuntime } from "../../connection/runtime";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import type { RelayTarget } from "../enrolmentStore";

const getCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:banneret:auto-budgets",
  tag: BANNERET_AUTO_BUDGET_WS_METHODS.get,
});
const setCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:banneret:auto-budget-set",
  tag: BANNERET_AUTO_BUDGET_WS_METHODS.set,
});
const waitsCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:banneret:ask-waits",
  tag: BANNERET_AUTO_BUDGET_WS_METHODS.waits,
});

const failure = (cause: Cause.Cause<unknown>, fallback: string) => {
  const error = Cause.squash(cause);
  return error instanceof Error && error.message ? error.message : fallback;
};

export async function autoBudgets({
  environmentId,
  relayOrigin,
}: RelayTarget): Promise<BanneretAutoBudgets> {
  const reply = await runAtomCommand(appAtomRegistry, getCommand, {
    environmentId,
    input: { relayOrigin },
  });
  if (reply._tag !== "Success") throw new Error(failure(reply.cause, "Could not read the budgets."));
  return reply.value;
}

async function set(
  { environmentId, relayOrigin }: RelayTarget,
  input: DistributiveOmit<BanneretAutoBudgetSetInput, "relayOrigin">,
) {
  const reply = await runAtomCommand(appAtomRegistry, setCommand, {
    environmentId,
    input: { relayOrigin, ...input } as BanneretAutoBudgetSetInput,
  });
  if (reply._tag !== "Success") throw new Error(failure(reply.cause, "Could not save the budget."));
  return reply.value;
}
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** Null removes the overall daily cap. */
export const saveDailyCap = (target: RelayTarget, cap: number | null) =>
  set(target, { kind: "dailyCap", cap });

export const saveRecipeBudget = (target: RelayTarget, budget: RecipeBudget) =>
  set(target, { kind: "recipe", budget });

/** Why each question that matched a rule still waits for its owner's click. */
export async function askWaits({
  environmentId,
  relayOrigin,
}: RelayTarget): Promise<readonly AskWait[]> {
  const reply = await runAtomCommand(appAtomRegistry, waitsCommand, {
    environmentId,
    input: { relayOrigin },
  });
  if (reply._tag !== "Success") throw new Error(failure(reply.cause, "Could not read the reasons."));
  return reply.value;
}

/** What a card says, in the owner's words (R83). */
export const WAIT_TEXT: Record<AskWait["reason"], string> = {
  no_account_on: "no account is switched on for this agent's runs.",
  no_account_under_limit: "no allowed account is under its limit.",
  unreadable: "usage cannot be read.",
  stopped: "the account is stopped.",
  no_model: "no allowed account has a model this agent can run on.",
  daily_cap: "the daily cap is reached.",
};
