// Banneret Hub: what the composer's memory chip reads and Memory settings change: budget, memory models,
// roundup and learning settings (docs/hub/prd/PRD-MEM-memory-parity.md, S14-S19, S27, S34, S36, S37).
// Three calls and no more, to stay under the server's RPC type-depth limit. Reads are open to a signed-in
// client; every change is the person's.
import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";

import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  EnvironmentAuthorizationError,
} from "./auth.ts";
import { NonNegativeInt, PositiveInt, ThreadId } from "./baseSchemas.ts";
import { ProviderInstanceId } from "./providerInstance.ts";
import { TaskLeaseError } from "./taskLeases.ts";

const error = Schema.Union([EnvironmentAuthorizationError, TaskLeaseError]);

export const MEMORY_BUDGET_WS_METHOD = "server.banneretMemoryBudget" as const;
export const MEMORY_MODELS_WS_METHOD = "server.banneretMemoryModels" as const;
export const MEMORY_ROUNDUP_WS_METHOD = "server.banneretMemoryRoundup" as const;

/** Shipped limits: the chat warns at 5% of its context window, and past 10% only the index is sent. */
export const DEFAULT_MEMORY_BUDGET_LIMITS = { warnPercent: 5, indexOnlyPercent: 10 } as const;

const percent = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }));
export const MemoryBudgetLimits = Schema.Struct({
  warnPercent: percent,
  indexOnlyPercent: percent,
}).check(Schema.makeFilter(({ warnPercent, indexOnlyPercent }) => warnPercent < indexOnlyPercent));
export type MemoryBudgetLimits = typeof MemoryBudgetLimits.Type;

export const MemoryBudgetState = Schema.Literals(["ok", "warn", "indexOnly"]);
export type MemoryBudgetState = typeof MemoryBudgetState.Type;

/** What memory adds to one turn of a chat, measured in tokens. */
export const MemoryBudgetView = Schema.Struct({
  /** False when the cost could not be worked out: the state is then `indexOnly`, never under the limit. */
  measured: Schema.Boolean,
  tokens: NonNegativeInt,
  /** The chat's context window; null when the provider does not report it, so only tokens show. */
  window: Schema.NullOr(PositiveInt),
  /** Tokens as a share of the window, to one decimal; null with no window. */
  percent: Schema.NullOr(Schema.Number),
  state: MemoryBudgetState,
  parts: Schema.Struct({
    rules: NonNegativeInt,
    index: NonNegativeInt,
    summary: NonNegativeInt,
    paths: NonNegativeInt,
  }),
});
export type MemoryBudgetView = typeof MemoryBudgetView.Type;

export const MemoryBudgetRequest = Schema.Union([
  /** The chat's budget now, with the limits that apply. */
  Schema.Struct({ kind: Schema.Literal("read"), threadId: ThreadId }),
  /** The limits alone. */
  Schema.Struct({ kind: Schema.Literal("limits") }),
  /** The person's new limits. A company's ceiling caps them and they never go above it. */
  Schema.Struct({
    kind: Schema.Literal("setLimits"),
    warnPercent: percent,
    indexOnlyPercent: percent,
  }),
]);
export type MemoryBudgetRequest = typeof MemoryBudgetRequest.Type;

export const MemoryBudgetResult = Schema.Struct({
  /** Whether the server verified the session as the person who can change memory settings. */
  person: Schema.Boolean,
  budget: Schema.NullOr(MemoryBudgetView),
  /** The limits in force: the person's, held down by the company's ceiling. */
  limits: MemoryBudgetLimits,
  /** The company's ceiling, when it set one. A company may lower the limits and never raise them. */
  ceiling: Schema.NullOr(MemoryBudgetLimits),
});
export type MemoryBudgetResult = typeof MemoryBudgetResult.Type;

/** What the person picks. Whether an entry runs on this machine is the server's to say, never the client's. */
export const MemoryModelInput = Schema.Struct({
  instanceId: ProviderInstanceId,
  model: Schema.NonEmptyString.check(Schema.isMaxLength(256)),
});
export type MemoryModelInput = typeof MemoryModelInput.Type;

export const MemoryModelStatus = Schema.Literals(["active", "standby", "unavailable", "skipped"]);
export type MemoryModelStatus = typeof MemoryModelStatus.Type;

export const MemoryModelEntry = Schema.Struct({
  id: Schema.String,
  ...MemoryModelInput.fields,
  /** Runs on this machine, so "Same provider only" does not skip it. Worked out by the server. */
  local: Schema.Boolean,
  status: MemoryModelStatus,
  /** Why it is unavailable or skipped, in plain words. */
  reason: Schema.NullOr(Schema.String),
});
export type MemoryModelEntry = typeof MemoryModelEntry.Type;

export const MemoryModelsView = Schema.Struct({
  /** Whether the server verified the session as the person who can change memory settings. */
  person: Schema.Boolean,
  entries: Schema.Array(MemoryModelEntry),
  sameProviderOnly: Schema.Boolean,
  /** The entry that answers memory work now. */
  active: Schema.NullOr(Schema.String),
  /** When and why the list last moved to another entry. */
  lastFallback: Schema.NullOr(
    Schema.Struct({
      at: Schema.String,
      from: Schema.String,
      to: Schema.NullOr(Schema.String),
      reason: Schema.String,
    }),
  ),
  /** Set while no entry can answer: the memory work is skipped. The chat's own model never stands in. */
  warning: Schema.NullOr(Schema.Struct({ at: Schema.String, text: Schema.String })),
});
export type MemoryModelsView = typeof MemoryModelsView.Type;

export const MemoryModelsRequest = Schema.Union([
  /** With a chat, entries of other providers read as skipped when "Same provider only" is on. */
  Schema.Struct({ kind: Schema.Literal("read"), threadId: Schema.optionalKey(ThreadId) }),
  Schema.Struct({
    kind: Schema.Literal("set"),
    entries: Schema.Array(MemoryModelInput).check(Schema.isMaxLength(16)),
    sameProviderOnly: Schema.Boolean,
  }),
]);
export type MemoryModelsRequest = typeof MemoryModelsRequest.Type;

export const MemoryRoundupMode = Schema.Literals(["off", "daily", "onOpen"]);
export type MemoryRoundupMode = typeof MemoryRoundupMode.Type;

const fadeDays = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 36500 }));
export const MemoryNoteFade = Schema.Struct({
  staleDays: fadeDays,
  archiveDays: fadeDays,
  skillStaleDays: fadeDays,
  skillArchiveDays: fadeDays,
});
export type MemoryNoteFade = typeof MemoryNoteFade.Type;

const idleMinutes = Schema.Int.check(Schema.isBetween({ minimum: 5, maximum: 10080 }));
/** This computer's learning settings: whether idle chats are read, and when an unused note fades. */
export const MemoryLearningSettings = Schema.Struct({
  idleLearning: Schema.Boolean,
  idleMinutes,
  /** All learning from chats is switched off in the settings file, so idle learning does nothing. */
  captureOff: Schema.Boolean,
  fade: MemoryNoteFade,
});
export type MemoryLearningSettings = typeof MemoryLearningSettings.Type;

export const MemoryRoundupView = Schema.Struct({
  /** Whether the server verified the session as the person who can change memory settings. */
  person: Schema.Boolean,
  mode: MemoryRoundupMode,
  /** Whether the roundup is shown now. Never true with the roundup off or nothing to review. */
  due: Schema.Boolean,
  /** What waits in To review. The count is quiet: it is read, never pushed. */
  count: NonNegativeInt,
  /** Sent with a read that names no chat (Settings), and after a change to them. */
  learning: Schema.optionalKey(MemoryLearningSettings),
  /** The items in To review, only while the roundup is due. */
  items: Schema.Array(
    Schema.Struct({
      key: Schema.String,
      text: Schema.String,
      box: Schema.String,
      why: Schema.String,
    }),
  ),
});
export type MemoryRoundupView = typeof MemoryRoundupView.Type;

export const MemoryRoundupRequest = Schema.Union([
  /**
   * `opening` says the person has just opened the main chat, which is what an `onOpen` roundup waits for.
   * Without a chat, only the mode is read: Settings has no chat to ask from.
   */
  Schema.Struct({
    kind: Schema.Literal("read"),
    threadId: Schema.optionalKey(ThreadId),
    opening: Schema.Boolean,
  }),
  Schema.Struct({ kind: Schema.Literal("set"), mode: MemoryRoundupMode }),
  /** The roundup was shown: a daily one does not come due again today. */
  Schema.Struct({ kind: Schema.Literal("shown") }),
  Schema.Struct({
    kind: Schema.Literal("setIdleLearning"),
    idleLearning: Schema.Boolean,
    idleMinutes,
  }),
  /** Each pair must be stale before it is archived. */
  Schema.Struct({ kind: Schema.Literal("setNoteFade"), fade: MemoryNoteFade }),
]);
export type MemoryRoundupRequest = typeof MemoryRoundupRequest.Type;

export const memoryChipRpcs = [
  Rpc.make(MEMORY_BUDGET_WS_METHOD, {
    payload: MemoryBudgetRequest,
    success: MemoryBudgetResult,
    error,
  }),
  Rpc.make(MEMORY_MODELS_WS_METHOD, {
    payload: MemoryModelsRequest,
    success: MemoryModelsView,
    error,
  }),
  Rpc.make(MEMORY_ROUNDUP_WS_METHOD, {
    payload: MemoryRoundupRequest,
    success: MemoryRoundupView,
    error,
  }),
] as const;

export const MEMORY_CHIP_RPC_SCOPES = {
  [MEMORY_BUDGET_WS_METHOD]: AuthOrchestrationReadScope,
  [MEMORY_MODELS_WS_METHOD]: AuthOrchestrationReadScope,
  [MEMORY_ROUNDUP_WS_METHOD]: AuthOrchestrationOperateScope,
} as const;

export const MEMORY_CHIP_RPC_AGGREGATES = {
  [MEMORY_BUDGET_WS_METHOD]: "orchestration",
  [MEMORY_MODELS_WS_METHOD]: "orchestration",
  [MEMORY_ROUNDUP_WS_METHOD]: "orchestration",
} as const;
