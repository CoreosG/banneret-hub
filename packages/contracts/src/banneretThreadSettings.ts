import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";
import { EnvironmentAuthorizationError } from "./auth.ts";
import { ProjectId, ThreadId } from "./baseSchemas.ts";

/**
 * A Banneret setting's value. On a tool row, `auto` runs a call without a card in the person's own
 * turns, `ask` holds it for an exact-call approval and `off` refuses it. On the Relay row, `auto` is
 * Allow and `ask` is Ask first.
 */
export const ToolSettingValue = Schema.Literals(["auto", "ask", "off"]);
export type ToolSettingValue = typeof ToolSettingValue.Type;

/** The key of the Relay row, in thread settings, personal defaults and a company's tool policy. */
export const relaySettingId = "relay";

/** One company rule from relay settings: a default the person may change, or a lock. */
export const CompanyToolRule = Schema.Struct({ value: ToolSettingValue, locked: Schema.Boolean });
export type CompanyToolRule = typeof CompanyToolRule.Type;
/** `workflow.toolPolicy`: rules keyed by tool id, or `relay` for the Relay row. */
export const CompanyToolPolicy = Schema.Record(Schema.String, CompanyToolRule);
export type CompanyToolPolicy = typeof CompanyToolPolicy.Type;

export const SettingSource = Schema.Literals([
  "sensitive",
  "unavailable",
  "lock",
  "thread",
  "personal",
  "company",
  "relay",
  "builtin",
]);
export type SettingSource = typeof SettingSource.Type;

export type SettingKind = "relay" | "tool" | "plugin";

export interface SettingLayers {
  readonly kind: SettingKind;
  readonly sensitive?: boolean;
  /** Undefined: no company rule. Null: the company's policy is unreadable or the workspace unknown. */
  readonly company: CompanyToolRule | null | undefined;
  readonly thread?: ToolSettingValue | undefined;
  readonly personal?: ToolSettingValue | undefined;
  /** False for delegated, linked and agent-made threads: they skip both defaults. */
  readonly takesDefaults: boolean;
  /** A tool row's fallback: the resolved Relay value. */
  readonly relay?: ToolSettingValue | undefined;
}

/** The values a person can pick on a row. Empty for a fixed row. */
export function settingChoices(kind: SettingKind, sensitive = false): readonly ToolSettingValue[] {
  if (sensitive) return [];
  if (kind === "relay") return ["ask", "auto"];
  if (kind === "plugin") return ["ask", "off"];
  return ["auto", "ask", "off"];
}

const clamp = (kind: SettingKind, value: ToolSettingValue): ToolSettingValue =>
  kind === "relay"
    ? value === "auto"
      ? "auto"
      : "ask"
    : kind === "plugin" && value === "auto"
      ? "ask"
      : value;

/**
 * The one resolution order, used by the approval hold and by every screen: company lock, then this
 * thread, then the personal default, then the company default, then the built-in (Ask first, which
 * a tool row follows through the Relay row). Sensitive tools always ask unless a company locks them off.
 */
export function resolveSetting(layers: SettingLayers): {
  value: ToolSettingValue;
  source: SettingSource;
} {
  const { kind, company } = layers;
  if (company === null) return { value: "ask", source: "unavailable" };
  if (layers.sensitive)
    return company?.locked && company.value === "off"
      ? { value: "off", source: "lock" }
      : { value: "ask", source: "sensitive" };
  if (company?.locked) return { value: clamp(kind, company.value), source: "lock" };
  if (layers.thread !== undefined) return { value: clamp(kind, layers.thread), source: "thread" };
  if (layers.takesDefaults && layers.personal !== undefined)
    return { value: clamp(kind, layers.personal), source: "personal" };
  if (layers.takesDefaults && company)
    return { value: clamp(kind, company.value), source: "company" };
  if (kind === "tool") return { value: layers.relay === "auto" ? "auto" : "ask", source: "relay" };
  return { value: "ask", source: "builtin" };
}

export const SettingRow = Schema.Struct({
  /** `relay`, or a tool id as the agent calls it. */
  id: Schema.String,
  name: Schema.String,
  /** `relay`, `banneret` for built-in tools, or `plugin:<source>`. */
  group: Schema.String,
  value: ToolSettingValue,
  source: SettingSource,
  choices: Schema.Array(ToolSettingValue),
  /** The value this row returns to without its thread setting; present while the thread sets it. */
  resetTo: Schema.optionalKey(ToolSettingValue),
});
export type SettingRow = typeof SettingRow.Type;

/** A tool source of a thread; `on` false turns all of its tools off in that thread. */
export const SettingGroup = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  on: Schema.Boolean,
});
export type SettingGroup = typeof SettingGroup.Type;

export const BanneretSettingsState = Schema.Struct({
  rows: Schema.Array(SettingRow),
  /** Tool sources of the thread. Empty for personal defaults. */
  groups: Schema.Array(SettingGroup),
  /** The company workspace's name; absent in Personal. */
  company: Schema.optionalKey(Schema.String),
});
export type BanneretSettingsState = typeof BanneretSettingsState.Type;

/** Rows this thread sets to something other than what it would get without them. */
export const threadChanges = (rows: ReadonlyArray<SettingRow>) =>
  rows.filter((row) => row.source === "thread" && row.resetTo !== row.value);

const ThreadTarget = Schema.Struct({
  threadId: ThreadId,
  /** A draft's project, for a thread that does not exist on the server yet. */
  projectId: Schema.optionalKey(ProjectId),
});

export class BanneretSettingsError extends Schema.TaggedError<BanneretSettingsError>()(
  "BanneretSettingsError",
  { message: Schema.String },
) {}

export const BANNERET_SETTINGS_WS_METHODS = {
  watch: "server.banneretSettingsWatch",
  set: "server.banneretSettingsSet",
} as const;

export const banneretSettingsRpcs = [
  Rpc.make(BANNERET_SETTINGS_WS_METHODS.watch, {
    stream: true,
    /** `target` null reads the personal defaults (Settings → Banneret). */
    payload: Schema.Struct({ target: Schema.NullOr(ThreadTarget) }),
    success: BanneretSettingsState,
    error: EnvironmentAuthorizationError,
  }),
  Rpc.make(BANNERET_SETTINGS_WS_METHODS.set, {
    /**
     * `id` is a row id, or `group:<id>` for a thread's tool source. `value` null resets the row;
     * on a group, `off` turns the source off and null turns it back on.
     */
    payload: Schema.Struct({
      target: Schema.NullOr(ThreadTarget),
      id: Schema.String,
      value: Schema.NullOr(ToolSettingValue),
    }),
    success: BanneretSettingsState,
    error: Schema.Union([EnvironmentAuthorizationError, BanneretSettingsError]),
  }),
] as const;
