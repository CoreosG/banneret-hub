// Banneret Hub: the usage guard. One guard belongs to one provider account and applies in every
// workspace that uses it. Percentages only. Events carry data, never prose.
import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";
import { EnvironmentAuthorizationError } from "./auth.ts";
import { IsoDateTime } from "./baseSchemas.ts";

export const UsagePercent = Schema.Number.check(
  Schema.isInt(),
  Schema.isBetween({ minimum: 1, maximum: 100 }),
);

export const USAGE_THRESHOLD_KINDS = ["warn", "stop", "switch"] as const;
export const UsageThresholdKind = Schema.Literals(USAGE_THRESHOLD_KINDS);
export type UsageThresholdKind = typeof UsageThresholdKind.Type;

/** Each threshold is optional: a missing one never fires. */
export const UsageThresholds = Schema.Struct({
  warn: Schema.optionalKey(UsagePercent),
  stop: Schema.optionalKey(UsagePercent),
  switch: Schema.optionalKey(UsagePercent),
});
export type UsageThresholds = typeof UsageThresholds.Type;

/**
 * What a company may say about its own workspace's use of accounts. It can only lower a threshold
 * or add one an account lacks. `provided` lists accounts the company supplies: read-only to the
 * person, with the company's thresholds. No relay sends this yet, so it resolves to none.
 */
export const CompanyUsagePolicy = Schema.Struct({
  thresholds: Schema.optionalKey(UsageThresholds),
  accounts: Schema.optionalKey(Schema.Record(Schema.String, UsageThresholds)),
  provided: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type CompanyUsagePolicy = typeof CompanyUsagePolicy.Type;

/** `off` and `unreadable` are the account's; the rest are for one workspace. */
export const UsageGuardState = Schema.Literals([
  "off",
  "normal",
  "warned",
  "stopped",
  "switched",
  "unreadable",
]);
export type UsageGuardState = typeof UsageGuardState.Type;

export const UsageReading = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("percent"),
    percent: Schema.Number,
    resetsAt: Schema.optionalKey(IsoDateTime),
    checkedAt: IsoDateTime,
  }),
  Schema.Struct({ kind: Schema.Literal("unreadable"), checkedAt: Schema.optionalKey(IsoDateTime) }),
]);
export type UsageReading = typeof UsageReading.Type;

export const UsageGuardWorkspaceView = Schema.Struct({
  workspaceId: Schema.String,
  name: Schema.String,
  state: UsageGuardState,
  /** The lower of the account's threshold and the company's, for this workspace. */
  effective: UsageThresholds,
  /** Which effective thresholds the company set or lowered. */
  companySet: Schema.Array(UsageThresholdKind),
});
export type UsageGuardWorkspaceView = typeof UsageGuardWorkspaceView.Type;

export const UsageGuardAccountView = Schema.Struct({
  accountKey: Schema.String,
  driver: Schema.String,
  label: Schema.String,
  enabled: Schema.Boolean,
  thresholds: UsageThresholds,
  /** A company supplies this account: only that company's configuration edits it. */
  readOnly: Schema.Boolean,
  reading: UsageReading,
  workspaces: Schema.Array(UsageGuardWorkspaceView),
});
export type UsageGuardAccountView = typeof UsageGuardAccountView.Type;

export const UsageGuardEvent = Schema.Struct({
  id: Schema.String,
  kind: UsageThresholdKind,
  accountKey: Schema.String,
  percent: Schema.Number,
  workspaceIds: Schema.Array(Schema.String),
  at: IsoDateTime,
});
export type UsageGuardEvent = typeof UsageGuardEvent.Type;

export const UsageGuardStatus = Schema.Struct({
  accounts: Schema.Array(UsageGuardAccountView),
  /** The newest events, oldest first. A client shows each id once. */
  events: Schema.Array(UsageGuardEvent),
});
export type UsageGuardStatus = typeof UsageGuardStatus.Type;

export const UsageGuardSetInput = Schema.Struct({
  accountKey: Schema.String,
  enabled: Schema.Boolean,
  thresholds: UsageThresholds,
});
export type UsageGuardSetInput = typeof UsageGuardSetInput.Type;

export const UsageGuardResumeInput = Schema.Struct({
  accountKey: Schema.String,
  workspaceId: Schema.String,
});
export type UsageGuardResumeInput = typeof UsageGuardResumeInput.Type;

export class UsageGuardError extends Schema.TaggedError<UsageGuardError>()("UsageGuardError", {
  code: Schema.Literals(["read_only", "unknown_account", "unknown_workspace", "invalid"]),
  message: Schema.String,
}) {}

const failure = Schema.Union([EnvironmentAuthorizationError, UsageGuardError]);

export const usageGuardRpcs = [
  Rpc.make("server.banneretUsageGuardWatch", {
    stream: true,
    payload: Schema.Struct({}),
    success: UsageGuardStatus,
    error: EnvironmentAuthorizationError,
  }),
  Rpc.make("server.banneretUsageGuardSet", {
    payload: UsageGuardSetInput,
    success: Schema.Void,
    error: failure,
  }),
  Rpc.make("server.banneretUsageGuardResume", {
    payload: UsageGuardResumeInput,
    success: Schema.Void,
    error: failure,
  }),
] as const;
