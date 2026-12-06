// Banneret Hub: an orchestrator's mode. Reactive (the default) works only when spoken to. Proactive
// runs a watcher: a scheduled check with no model usage that wakes the orchestrator once, with a short
// note, when a chosen check finds a change (docs/hub/prd/PRD-ORCH-thread-header.md, R12 to R16).
import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";
import { AuthOrchestrationOperateScope, EnvironmentAuthorizationError } from "./auth.ts";
import { ThreadId } from "./baseSchemas.ts";

export const OrchestratorWatchTrigger = Schema.Literals([
  "mentions",
  "asks",
  "failingChecks",
  "stuckTasks",
  "approvals",
  "machineState",
]);
export type OrchestratorWatchTrigger = typeof OrchestratorWatchTrigger.Type;
const ORCHESTRATOR_WATCH_TRIGGERS = OrchestratorWatchTrigger.literals;

export const OrchestratorWatchInterval = Schema.Literals([1, 5, 10, 15, 30]);
const ClockTime = Schema.String.check(Schema.isPattern(/^([01]\d|2[0-3]):[0-5]\d$/));

/** Machine-local clock times; an end before the start wraps past midnight. */
export const OrchestratorQuietHours = Schema.Struct({ start: ClockTime, end: ClockTime });

export const OrchestratorWatchSettings = Schema.Struct({
  mode: Schema.Literals(["reactive", "proactive"]),
  /** Minutes between checks. */
  intervalMinutes: OrchestratorWatchInterval,
  triggers: Schema.Array(OrchestratorWatchTrigger),
  quietHours: Schema.NullOr(OrchestratorQuietHours),
  maxWakesPerHour: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 60 })),
  /** Whether the wake note asks the orchestrator to ping the person for what it cannot do itself. */
  notify: Schema.Boolean,
});
export type OrchestratorWatchSettings = typeof OrchestratorWatchSettings.Type;

/** What a new orchestrator has, and what Proactive starts from when it is turned on. */
export const DEFAULT_ORCHESTRATOR_WATCH_SETTINGS: OrchestratorWatchSettings = {
  mode: "reactive",
  intervalMinutes: 10,
  triggers: ORCHESTRATOR_WATCH_TRIGGERS,
  quietHours: null,
  maxWakesPerHour: 4,
  notify: true,
};

/** Why a settings value cannot be saved, or undefined when it can. */
export const orchestratorWatchSettingsProblem = (
  settings: OrchestratorWatchSettings,
): string | undefined => {
  if (new Set(settings.triggers).size !== settings.triggers.length)
    return "A check is listed twice.";
  if (settings.mode === "proactive" && settings.triggers.length === 0)
    return "Choose at least one check.";
  if (settings.quietHours !== null && settings.quietHours.start === settings.quietHours.end)
    return "Quiet hours start and end at the same time.";
  return undefined;
};

export const OrchestratorWatchStatus = Schema.Struct({
  settings: OrchestratorWatchSettings,
  lastCheckAt: Schema.NullOr(Schema.String),
  nextCheckAt: Schema.NullOr(Schema.String),
  lastWakeAt: Schema.NullOr(Schema.String),
  lastWakeReason: Schema.NullOr(Schema.String),
  /** Wakes sent in the last 60 minutes. */
  wakesThisHour: Schema.Int,
  /** Why changes already found are not yet sent. */
  waiting: Schema.NullOr(Schema.Literals(["quiet_hours", "hourly_limit", "paused"])),
  /** Changes found and kept for the next wake. */
  pendingChanges: Schema.Int,
  /** Checks with no source to read here (Personal has no company to ask), or that could not be read. */
  unavailable: Schema.Array(OrchestratorWatchTrigger),
});
export type OrchestratorWatchStatus = typeof OrchestratorWatchStatus.Type;

export class OrchestratorWatchError extends Schema.TaggedError<OrchestratorWatchError>()(
  "OrchestratorWatchError",
  {
    code: Schema.Literals(["not_orchestrator", "invalid_settings", "not_a_person", "unavailable"]),
    message: Schema.String,
  },
) {}

export const ORCHESTRATOR_WATCH_METHOD = "server.banneretOrchestratorWatch" as const;

/**
 * A change to some of the settings. Only the fields it names change; the server merges them onto what it
 * holds, so a screen that saved one setting never writes back an old copy of another.
 */
export const OrchestratorWatchPatch = Schema.Struct({
  mode: Schema.optionalKey(OrchestratorWatchSettings.fields.mode),
  intervalMinutes: Schema.optionalKey(OrchestratorWatchSettings.fields.intervalMinutes),
  triggers: Schema.optionalKey(OrchestratorWatchSettings.fields.triggers),
  quietHours: Schema.optionalKey(OrchestratorWatchSettings.fields.quietHours),
  maxWakesPerHour: Schema.optionalKey(OrchestratorWatchSettings.fields.maxWakesPerHour),
  notify: Schema.optionalKey(OrchestratorWatchSettings.fields.notify),
});
export type OrchestratorWatchPatch = typeof OrchestratorWatchPatch.Type;

/**
 * With `patch`, changes the named settings (a person's session only); without, reads. `scope` is the workspace key
 * the orchestrator's designations sit under (`personal` or a company workspace's id).
 */
export const OrchestratorWatchRpc = Rpc.make(ORCHESTRATOR_WATCH_METHOD, {
  payload: Schema.Struct({
    scope: Schema.NonEmptyString,
    threadId: ThreadId,
    patch: Schema.optionalKey(OrchestratorWatchPatch),
  }),
  success: OrchestratorWatchStatus,
  error: Schema.Union([EnvironmentAuthorizationError, OrchestratorWatchError]),
});

export const ORCHESTRATOR_WATCH_RPC_SCOPES = {
  [ORCHESTRATOR_WATCH_METHOD]: AuthOrchestrationOperateScope,
} as const;
export const ORCHESTRATOR_WATCH_RPC_AGGREGATES = {
  [ORCHESTRATOR_WATCH_METHOD]: "orchestration",
} as const;
