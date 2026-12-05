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

/**
 * What a thread's agent remembers. `chat`: only this chat's own summary. `project` adds the thread's
 * project notes (and the person's standing rules, read-only); `global` adds the workspace's personal
 * notes. Ordered: each value includes everything before it.
 */
export const MemoryScope = Schema.Literals(["off", "chat", "project", "global"]);
export type MemoryScope = typeof MemoryScope.Type;
const memoryScopes = MemoryScope.literals;
const scopeRank = (scope: MemoryScope) => memoryScopes.indexOf(scope);

/** The role a thread plays in its workspace; Memory defaults and company ceilings are kept per role. */
export const MemoryRole = Schema.Literals([
  "ordinary",
  "projectOrchestrator",
  "globalOrchestrator",
]);
export type MemoryRole = typeof MemoryRole.Type;

const builtinMemoryScope: Readonly<Record<MemoryRole, MemoryScope>> = {
  ordinary: "chat",
  projectOrchestrator: "project",
  globalOrchestrator: "global",
};

/** One role's company rule: a default the person may change, and a ceiling nobody can go above. */
export const CompanyMemoryRule = Schema.Struct({
  default: Schema.optionalKey(MemoryScope),
  ceiling: Schema.optionalKey(MemoryScope),
});
export type CompanyMemoryRule = typeof CompanyMemoryRule.Type;
/** `workflow.memoryPolicy`: rules keyed by role. */
export const CompanyMemoryPolicy = Schema.Struct({
  ordinary: Schema.optionalKey(CompanyMemoryRule),
  projectOrchestrator: Schema.optionalKey(CompanyMemoryRule),
  globalOrchestrator: Schema.optionalKey(CompanyMemoryRule),
});
export type CompanyMemoryPolicy = typeof CompanyMemoryPolicy.Type;

export const MemorySource = Schema.Literals([
  "lock",
  "unavailable",
  "thread",
  "personal",
  "company",
  "builtin",
]);
export type MemorySource = typeof MemorySource.Type;

export interface MemoryLayers {
  readonly role: MemoryRole;
  /** Undefined: no company rule. Null: the company's policy is unreadable or the workspace unknown. */
  readonly company: CompanyMemoryRule | null | undefined;
  readonly thread?: MemoryScope | undefined;
  readonly personal?: MemoryScope | undefined;
  readonly takesDefaults: boolean;
  /** False in a chat with no project, where `project` is not a choice. */
  readonly hasProject: boolean;
}

/** The highest value a thread may choose: the company ceiling, or This chat only when it is unreadable. */
export const memoryCeiling = (company: CompanyMemoryRule | null | undefined): MemoryScope =>
  company === null ? "chat" : (company?.ceiling ?? "global");

/** The values a person can pick: everything at or under the ceiling, without `project` when there is none. */
export function memoryChoices(layers: Pick<MemoryLayers, "company" | "hasProject">) {
  const ceiling = scopeRank(memoryCeiling(layers.company));
  return memoryScopes.filter(
    (scope) => scopeRank(scope) <= ceiling && (layers.hasProject || scope !== "project"),
  );
}

/**
 * The Memory row's one resolution order: thread, then the personal default, then the company default,
 * then the built-in for the role, all capped by the company ceiling (This chat only when the policy is
 * unreadable). After the cap, `project` in a chat with no project falls back to This chat only.
 */
export function resolveMemoryScope(layers: MemoryLayers): {
  value: MemoryScope;
  source: MemorySource;
} {
  const pick: { value: MemoryScope; source: MemorySource } =
    layers.thread !== undefined
      ? { value: layers.thread, source: "thread" }
      : layers.takesDefaults && layers.personal !== undefined
        ? { value: layers.personal, source: "personal" }
        : layers.takesDefaults && layers.company?.default !== undefined
          ? { value: layers.company.default, source: "company" }
          : { value: builtinMemoryScope[layers.role], source: "builtin" };
  // Ceiling first, then availability: a ceiling of `project` must not hand a chat with no project
  // the project value it cannot have.
  const ceiling = memoryCeiling(layers.company);
  const capped: { value: MemoryScope; source: MemorySource } =
    scopeRank(pick.value) > scopeRank(ceiling)
      ? { value: ceiling, source: layers.company === null ? "unavailable" : "lock" }
      : pick;
  return capped.value === "project" && !layers.hasProject ? { ...capped, value: "chat" } : capped;
}

/** A thread's Memory row, or one role's default in Settings → Banneret. */
export const MemorySetting = Schema.Struct({
  role: MemoryRole,
  value: MemoryScope,
  source: MemorySource,
  choices: Schema.Array(MemoryScope),
  /** The company ceiling when it is below `global`. */
  ceiling: Schema.optionalKey(MemoryScope),
  /** The value without this level's setting; present while this level sets it. */
  resetTo: Schema.optionalKey(MemoryScope),
});
export type MemorySetting = typeof MemorySetting.Type;

/** The `set` id of a thread's Memory row, or `memory:<role>` for a personal default. */
export const memorySettingId = "memory";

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
  /** A thread's Memory row, or one per role for the personal defaults. */
  memory: Schema.optionalKey(Schema.Array(MemorySetting)),
  /** Set while the local settings cannot be read: every row fails closed and nothing can be saved. */
  warning: Schema.optionalKey(Schema.String),
});
export type BanneretSettingsState = typeof BanneretSettingsState.Type;

/** Rows this thread sets to something other than what it would get without them. */
export const threadChanges = (rows: ReadonlyArray<SettingRow>) =>
  rows.filter((row) => row.source === "thread" && row.resetTo !== row.value);

/** Whether this thread sets Memory to something other than what it would get without it. */
export const memoryChanged = (state: Pick<BanneretSettingsState, "memory">) =>
  state.memory?.some((row) => row.source === "thread" && row.resetTo !== row.value) ?? false;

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
     * on a group, `off` turns the source off and null turns it back on. `memory` (a thread) and
     * `memory:<role>` (a personal default) take a Memory value.
     */
    payload: Schema.Struct({
      target: Schema.NullOr(ThreadTarget),
      id: Schema.String,
      value: Schema.NullOr(Schema.Union([ToolSettingValue, MemoryScope])),
    }),
    success: BanneretSettingsState,
    error: Schema.Union([EnvironmentAuthorizationError, BanneretSettingsError]),
  }),
] as const;
