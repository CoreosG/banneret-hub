// Banneret Hub: the usage guard. One guard belongs to one provider account and applies in every
// workspace that uses it. Percentages only. Events carry data, never prose.
import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";
import { EnvironmentAuthorizationError } from "./auth.ts";
import { IsoDateTime } from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";
import { ProviderInstanceId } from "./providerInstance.ts";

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

/** The four switch choices each workspace makes. All start off. */
export const UsageSwitchOptions = Schema.Struct({
  /** Also switch running chats after their current turn (and idle chats now). */
  runningChats: Schema.Boolean,
  /** Include the orchestrator's own thread. */
  orchestrator: Schema.Boolean,
  /** Switch back when the usage window resets. */
  switchBack: Schema.Boolean,
  /** Apply the switch without the approval card. */
  withoutAsking: Schema.Boolean,
});
export type UsageSwitchOptions = typeof UsageSwitchOptions.Type;
export const noUsageSwitchOptions: UsageSwitchOptions = {
  runningChats: false,
  orchestrator: false,
  switchBack: false,
  withoutAsking: false,
};

/** One workspace's ordered fallback list and options. An empty list starts from the saved fallback model. */
export const UsageGuardWorkspaceSettings = Schema.Struct({
  workspaceId: Schema.String,
  fallbacks: Schema.Array(ModelSelection),
  options: UsageSwitchOptions,
});
export type UsageGuardWorkspaceSettings = typeof UsageGuardWorkspaceSettings.Type;

/** What a switch would move: the projects, and the chats with when each moves. */
export const UsageSwitchPreview = Schema.Struct({
  /** Names what the preview lists. An approval applies only the preview with this id. */
  id: Schema.String,
  /** The first usable fallback, or null when none in the list can take the work. */
  target: Schema.NullOr(ModelSelection),
  projects: Schema.Array(Schema.Struct({ projectId: Schema.String, title: Schema.String })),
  recipes: Schema.optionalKey(
    Schema.Array(Schema.Struct({ recipeId: Schema.String, title: Schema.String })),
  ),
  chats: Schema.Array(
    Schema.Struct({
      threadId: Schema.String,
      title: Schema.String,
      when: Schema.Literals(["now", "after_turn"]),
    }),
  ),
  /** Chats on the account that this switch leaves alone, and why. */
  staying: Schema.Array(
    Schema.Struct({
      threadId: Schema.String,
      title: Schema.String,
      reason: Schema.Literals(["orchestrator", "chats_off"]),
    }),
  ),
});
export type UsageSwitchPreview = typeof UsageSwitchPreview.Type;

export const UsageSwitchView = Schema.Struct({
  status: Schema.Literals([
    "awaiting",
    "applying",
    "applied",
    "undoing",
    "undone",
    "declined",
    "unavailable",
  ]),
  preview: Schema.optionalKey(UsageSwitchPreview),
  /** What an applied switch moved. Undo restores exactly these. */
  moved: Schema.optionalKey(
    Schema.Struct({
      projects: Schema.Number,
      recipes: Schema.optionalKey(Schema.Number),
      chats: Schema.Number,
      pendingChats: Schema.Number,
      /** Moves that did not land, chats left alone because they changed, and restores that failed. */
      skipped: Schema.Number,
      failed: Schema.Number,
    }),
  ),
});
export type UsageSwitchView = typeof UsageSwitchView.Type;

export const UsageGuardWorkspaceView = Schema.Struct({
  workspaceId: Schema.String,
  name: Schema.String,
  state: UsageGuardState,
  /** The lower of the account's threshold and the company's, for this workspace. */
  effective: UsageThresholds,
  /** Which effective thresholds the company set or lowered. */
  companySet: Schema.Array(UsageThresholdKind),
  switch: Schema.optionalKey(UsageSwitchView),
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
  /** Set when usage can't be read: the account's instances still waiting for the person's OK to read it. */
  needsUsageAccess: Schema.optionalKey(Schema.Array(ProviderInstanceId)),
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
  /** Each workspace's fallback list and options. */
  workspaces: Schema.Array(UsageGuardWorkspaceSettings),
  /** The newest events, oldest first. A client shows each id once. */
  events: Schema.Array(UsageGuardEvent),
  /**
   * Whether the session reading this is a verified person's. Anyone else gets accounts, thresholds and
   * readings with no workspace, preview, event or fallback detail, and no controls.
   */
  person: Schema.Boolean,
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

export const UsageSwitchActionInput = Schema.Struct({
  accountKey: Schema.String,
  workspaceId: Schema.String,
  action: Schema.Literals(["approve", "decline", "undo"]),
  /** The thread the card is in. It must belong to the workspace, or the call is refused. */
  threadId: Schema.String,
  /** The preview the person reviewed. An approval needs it, and an approval of another one is refused. */
  previewId: Schema.optionalKey(Schema.String),
});
export type UsageSwitchActionInput = typeof UsageSwitchActionInput.Type;

export class UsageGuardError extends Schema.TaggedError<UsageGuardError>()("UsageGuardError", {
  code: Schema.Literals([
    "read_only",
    "unknown_account",
    "unknown_workspace",
    "invalid",
    "no_switch",
    "declined",
    "no_fallback",
    "not_person",
    "preview_changed",
    "preview_required",
    "not_in_workspace",
  ]),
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
  Rpc.make("server.banneretUsageGuardWorkspaceSet", {
    payload: UsageGuardWorkspaceSettings,
    success: Schema.Void,
    error: failure,
  }),
  Rpc.make("server.banneretUsageGuardSwitch", {
    payload: UsageSwitchActionInput,
    success: Schema.Void,
    error: failure,
  }),
  Rpc.make("server.banneretUsageGuardResume", {
    payload: UsageGuardResumeInput,
    success: Schema.Void,
    error: failure,
  }),
] as const;
