// Banneret Hub: the RPCs behind the composer's memory chip and the Memory settings
// (docs/hub/prd/PRD-MEM-memory-parity.md, S14-S19, S27, S34). A read is open to a signed-in client; every
// change is the person's, checked by the server and not by the client.
import {
  MEMORY_BUDGET_WS_METHOD,
  MEMORY_MODELS_WS_METHOD,
  MEMORY_ROUNDUP_WS_METHOD,
  type MemoryBudgetRequest,
  type MemoryModelsRequest,
  type MemoryRoundupRequest,
  TaskLeaseError,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { ServerEnvironment } from "../../environment/ServerEnvironment.ts";
import { hubServes } from "./access.ts";
import {
  limitsInForce,
  MemoryBudgetCeiling,
  measureBudget,
  writePersonLimits,
} from "./memoryBudget.ts";
import { memoryModelsView, setMemoryModels } from "./memoryModels.ts";
import { markRoundupShown, readRoundup, roundupModeOnly, setRoundupMode } from "./roundup.ts";

const fail = (reason: "unavailable" | "failed" | "invalid", detail: string) =>
  new TaskLeaseError({ reason, detail });

const isLeaseError = Schema.is(TaskLeaseError);
const toFailure = (error: unknown) =>
  isLeaseError(error) ? error : fail("failed", "Memory settings could not be read or written.");

export const memoryChipRpcHandlers = (person: Effect.Effect<boolean>) => {
  const refuseChange = () =>
    fail("unavailable", "Only a person can change memory, from their own device.");
  const limits = Effect.gen(function* () {
    return {
      limits: yield* limitsInForce,
      ceiling: (yield* MemoryBudgetCeiling) ?? null,
    };
  });
  const budget = Effect.fn("BanneretMemory.chip.budget")(function* (input: MemoryBudgetRequest) {
    const verified = yield* person;
    if (input.kind === "setLimits") {
      if (!verified) return yield* refuseChange();
      if (input.warnPercent >= input.indexOnlyPercent)
        return yield* fail("invalid", "The warning limit must be lower than the index-only limit.");
      yield* writePersonLimits({
        warnPercent: input.warnPercent,
        indexOnlyPercent: input.indexOnlyPercent,
      });
    }
    const now = yield* limits;
    const canMeasure =
      input.kind === "read" &&
      (yield* hubServes(
        input.threadId,
        yield* (yield* ServerEnvironment).getEnvironmentId,
        "memory",
      ));
    return {
      person: verified,
      budget: input.kind === "read" && canMeasure ? yield* measureBudget(input.threadId) : null,
      ...now,
    };
  }, Effect.mapError(toFailure));
  const models = Effect.fn("BanneretMemory.chip.models")(function* (input: MemoryModelsRequest) {
    const verified = yield* person;
    if (input.kind === "set") {
      if (!verified) return yield* refuseChange();
      yield* setMemoryModels(input);
    }
    const view = yield* memoryModelsView(input.kind === "read" ? input.threadId : undefined);
    return { ...view, person: verified };
  }, Effect.mapError(toFailure));
  const roundup = Effect.fn("BanneretMemory.chip.roundup")(function* (input: MemoryRoundupRequest) {
    const verified = yield* person;
    if (input.kind === "read")
      return { ...(yield* readRoundup({ ...input, includeItems: verified })), person: verified };
    if (!verified) return yield* refuseChange();
    if (input.kind === "set") yield* setRoundupMode(input.mode);
    else yield* markRoundupShown();
    return { person: verified, mode: yield* roundupModeOnly, due: false, count: 0, items: [] };
  }, Effect.mapError(toFailure));
  return {
    [MEMORY_BUDGET_WS_METHOD]: budget,
    [MEMORY_MODELS_WS_METHOD]: models,
    [MEMORY_ROUNDUP_WS_METHOD]: roundup,
  };
};
