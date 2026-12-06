// Banneret Hub: the memory chip's three calls (budget, memory models, roundup). Every change is the
// person's and the server checks it; the screens only hide what a session cannot do.
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  MemoryBudgetRequest,
  MemoryBudgetResult,
  MemoryModelsRequest,
  MemoryModelsView,
  MemoryRoundupRequest,
  MemoryRoundupView,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { connectionAtomRuntime } from "../../connection/runtime";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useCanChangeUsageGuard } from "../usageGuard/store";
import { problemText } from "./logic";

const budget = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:memory-chip:budget",
  tag: "server.banneretMemoryBudget",
});
const models = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:memory-chip:models",
  tag: "server.banneretMemoryModels",
});
const roundup = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:memory-chip:roundup",
  tag: "server.banneretMemoryRoundup",
});

/**
 * Whether this is a verified person's session. The server says so in the status feed it already
 * sends; anyone else reads values and sees no controls, and the server refuses their change anyway.
 */
export function useVerifiedPerson(environmentId: EnvironmentId | null | undefined) {
  return useCanChangeUsageGuard(environmentId);
}

export type Outcome<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly message: string };

const outcome = <T>(reply: {
  readonly _tag: string;
  readonly value?: unknown;
  readonly cause?: Cause.Cause<unknown>;
}): Outcome<T> => {
  if (reply._tag === "Success") return { ok: true, value: reply.value as T };
  const error = reply.cause ? Cause.squash(reply.cause) : undefined;
  const fields = error as { reason?: string; detail?: string } | undefined;
  return { ok: false, message: problemText(fields?.reason, fields?.detail) };
};

export async function callBudget(environmentId: EnvironmentId, input: MemoryBudgetRequest) {
  return outcome<MemoryBudgetResult>(
    await runAtomCommand(appAtomRegistry, budget, { environmentId, input }),
  );
}
export async function callModels(environmentId: EnvironmentId, input: MemoryModelsRequest) {
  return outcome<MemoryModelsView>(
    await runAtomCommand(appAtomRegistry, models, { environmentId, input }),
  );
}
export async function callRoundup(environmentId: EnvironmentId, input: MemoryRoundupRequest) {
  return outcome<MemoryRoundupView>(
    await runAtomCommand(appAtomRegistry, roundup, { environmentId, input }),
  );
}
