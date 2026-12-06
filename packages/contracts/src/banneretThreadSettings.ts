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
 * The four memory boxes of a thread, in precedence order (most specific first): `chat` is the
 * chat's own summary, `project` the project's notes, `workspace` the workspace's notes and `personal`
 * the person's own notes across every workspace. A thread ticks any combination; none is Off.
 */
export const MemoryBox = Schema.Literals(["chat", "project", "workspace", "personal"]);
export type MemoryBox = typeof MemoryBox.Type;
export const memoryBoxes: ReadonlyArray<MemoryBox> = MemoryBox.literals;
/** A thread's ticked boxes. `[]` is Off, and is not the same as no value. */
export const MemoryBoxes = Schema.Array(MemoryBox);
export type MemoryBoxes = typeof MemoryBoxes.Type;

/** Unique boxes in precedence order, so two equal choices are equal arrays. */
export const normalizeBoxes = (boxes: Iterable<MemoryBox>): MemoryBox[] => {
  const set = new Set(boxes);
  return memoryBoxes.filter((box) => set.has(box));
};
export const sameBoxes = (a: Iterable<MemoryBox>, b: Iterable<MemoryBox>) =>
  normalizeBoxes(a).join() === normalizeBoxes(b).join();
/** The boxes that hold notes (the others are this chat's own summary). */
export const noteBoxes = (boxes: ReadonlyArray<MemoryBox>) => boxes.filter((box) => box !== "chat");

/** The role a thread plays in its workspace; Memory defaults and company rules are kept per role. */
export const MemoryRole = Schema.Literals([
  "ordinary",
  "projectOrchestrator",
  "globalOrchestrator",
]);
export type MemoryRole = typeof MemoryRole.Type;

/** Role defaults when nothing else is set. */
const builtinMemoryBoxes: Readonly<Record<MemoryRole, ReadonlyArray<MemoryBox>>> = {
  ordinary: ["chat"],
  projectOrchestrator: ["chat", "project", "personal"],
  globalOrchestrator: ["chat", "workspace", "personal"],
};

/** One role's company rule: the boxes new threads start with, and the boxes nobody can tick beyond. */
export const CompanyMemoryRule = Schema.Struct({
  default: Schema.optionalKey(MemoryBoxes),
  allowed: Schema.optionalKey(MemoryBoxes),
  /** The pre-boxes ladder ceiling. Never valid: a policy that still sends it is unreadable, so it fails closed. */
  ceiling: Schema.optionalKey(Schema.Never),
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
  readonly thread?: ReadonlyArray<MemoryBox> | undefined;
  readonly personal?: ReadonlyArray<MemoryBox> | undefined;
  readonly takesDefaults: boolean;
  /** False in a chat with no project, where `project` is not a choice. */
  readonly hasProject: boolean;
}

/** The boxes a company allows a role: all four, or This chat only when its policy is unreadable. */
export const memoryAllowed = (
  company: CompanyMemoryRule | null | undefined,
): ReadonlyArray<MemoryBox> =>
  company === null ? ["chat"] : normalizeBoxes(company?.allowed ?? memoryBoxes);

/** The boxes a person can tick: the allowed ones, without `project` when there is no project. */
export const memoryChoices = (layers: Pick<MemoryLayers, "company" | "hasProject">) =>
  memoryAllowed(layers.company).filter((box) => layers.hasProject || box !== "project");

/**
 * Which box wins a key held in more than one: the person's choice when it is one of them, otherwise the
 * most specific (chat, project, workspace, personal). Differently keyed notes that disagree are a
 * judgement for the memory models, which are not built; this covers only the same key.
 */
export function resolveClash(
  held: ReadonlyArray<MemoryBox>,
  chosen?: MemoryBox | undefined,
): MemoryBox {
  return chosen !== undefined && held.includes(chosen) ? chosen : normalizeBoxes(held)[0]!;
}

/** A request capped by every limit in turn: what is left, and what was dropped. */
export function capMemoryBoxes(
  requested: ReadonlyArray<MemoryBox>,
  ...limits: ReadonlyArray<ReadonlyArray<MemoryBox>>
) {
  const asked = normalizeBoxes(requested);
  const boxes = asked.filter((box) => limits.every((limit) => limit.includes(box)));
  return { boxes, dropped: asked.filter((box) => !boxes.includes(box)) };
}

/**
 * The Memory row's one resolution order: thread, then the personal default, then the company default,
 * then the built-in for the role, all capped by the company's allowed boxes (This chat only when the
 * policy is unreadable). After the cap, `project` in a chat with no project is dropped.
 */
export function resolveMemoryBoxes(layers: MemoryLayers): {
  boxes: MemoryBox[];
  source: MemorySource;
} {
  const pick: { boxes: ReadonlyArray<MemoryBox>; source: MemorySource } =
    layers.thread !== undefined
      ? { boxes: layers.thread, source: "thread" }
      : layers.takesDefaults && layers.personal !== undefined
        ? { boxes: layers.personal, source: "personal" }
        : layers.takesDefaults && layers.company?.default !== undefined
          ? { boxes: layers.company.default, source: "company" }
          : { boxes: builtinMemoryBoxes[layers.role], source: "builtin" };
  const { boxes, dropped } = capMemoryBoxes(pick.boxes, memoryAllowed(layers.company));
  const source: MemorySource =
    dropped.length > 0 ? (layers.company === null ? "unavailable" : "lock") : pick.source;
  // Availability comes after the cap: a chat with no project cannot have the project box.
  return { boxes: boxes.filter((box) => layers.hasProject || box !== "project"), source };
}

/** A thread's Memory row, or one role's default in Settings → Banneret. */
export const MemorySetting = Schema.Struct({
  role: MemoryRole,
  boxes: MemoryBoxes,
  source: MemorySource,
  /** The boxes this row can tick. The others are shown and cannot be ticked. */
  choices: MemoryBoxes,
  /** The company's allowed boxes, when they are fewer than all four. */
  allowed: Schema.optionalKey(MemoryBoxes),
  /** The boxes without this level's setting; present while this level sets them. */
  resetTo: Schema.optionalKey(MemoryBoxes),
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
  state.memory?.some(
    (row) =>
      row.source === "thread" && (row.resetTo === undefined || !sameBoxes(row.resetTo, row.boxes)),
  ) ?? false;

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
     * `memory:<role>` (a personal default) take the ticked boxes.
     */
    payload: Schema.Struct({
      target: Schema.NullOr(ThreadTarget),
      id: Schema.String,
      value: Schema.NullOr(Schema.Union([ToolSettingValue, MemoryBoxes])),
    }),
    success: BanneretSettingsState,
    error: Schema.Union([EnvironmentAuthorizationError, BanneretSettingsError]),
  }),
] as const;
