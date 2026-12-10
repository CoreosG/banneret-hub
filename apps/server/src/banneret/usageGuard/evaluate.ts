// Banneret Hub: one pass of the usage guard over fixed inputs. It decides what fired, what is
// stopped and what each view shows; the service around it reads providers and saves the result.
// Marks and stops are kept for each usage window, so a model-specific window holds only the models
// it applies to, and a threshold latches until its own window resets.
import {
  USAGE_THRESHOLD_KINDS,
  type CompanyUsagePolicy,
  type ModelSelection,
  type ServerProvider,
  type UsageGuardWorkspaceSettings,
  type UsageSwitchPreview,
  type UsageGuardAccountView,
  type UsageThresholdKind,
  type UsageThresholds,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import {
  accountKeysOf,
  companyThresholdsFor,
  crossings,
  effectiveThresholds,
  isProvidedByCompany,
  newestReading,
  readUsage,
  type Marks,
  type Reading,
  type WindowScope,
} from "./rules.ts";

/** A held window: when it began, when it ends, which models it holds, which instances share it. */
export interface Stop extends WindowScope {
  readonly since: string;
  readonly resetsAt?: string;
  readonly instanceIds: ReadonlyArray<string>;
}
type ByWindow<T> = Readonly<Record<string, T>>;

/** What a switch moved, so Undo restores exactly that and nothing else. Each move is written down. */
export interface Moved {
  readonly recipes?: ReadonlyArray<{
    readonly recipeId: string;
    readonly projectId: string;
    readonly previous: ModelSelection;
    readonly state: "planned" | "done" | "skipped";
    readonly undo?: "restored" | "kept";
  }>;
  readonly projects: ReadonlyArray<{
    readonly projectId: string;
    /** The project's own default before; null when it inherited the machine's. */
    readonly previous: ModelSelection | null;
    readonly state: "planned" | "done" | "failed";
    readonly undo?: "restored" | "kept" | "failed";
  }>;
  readonly chats: ReadonlyArray<{
    readonly threadId: string;
    readonly previous: ModelSelection;
    /** A running chat waits for its turn to end; one that moved away or was changed is skipped. */
    readonly state: "planned" | "switched" | "pending" | "skipped" | "failed";
    readonly reason?: string;
    readonly undo?: "restored" | "kept" | "failed";
  }>;
}
/**
 * One account's switch in one workspace. `windowEndsAt` ends "Don't switch" and a switch-back wait.
 * awaiting -> applying -> applied -> undoing -> undone; awaiting -> declined.
 */
export interface SwitchRecord {
  readonly status:
    | "awaiting"
    | "applying"
    | "applied"
    | "undoing"
    | "undone"
    | "declined"
    | "unavailable";
  readonly windowEndsAt?: string;
  readonly applyNonce?: string;
  readonly target?: ModelSelection;
  readonly preview?: UsageSwitchPreview;
  readonly moved?: Moved;
}
/** What the guard keeps between passes. Marks and stops are per account, workspace, then window. */
export interface GuardData {
  readonly settings: Readonly<Record<string, { enabled: boolean; thresholds: UsageThresholds }>>;
  readonly marks: Readonly<Record<string, Readonly<Record<string, ByWindow<Marks>>>>>;
  readonly stops: Readonly<Record<string, Readonly<Record<string, ByWindow<Stop>>>>>;
  /** Each workspace's fallback list and options, by workspace key. */
  readonly workspaces: Readonly<Record<string, Omit<UsageGuardWorkspaceSettings, "workspaceId">>>;
  readonly switches: Readonly<Record<string, Readonly<Record<string, SwitchRecord>>>>;
}
export const emptyGuardData: GuardData = {
  settings: {},
  marks: {},
  stops: {},
  workspaces: {},
  switches: {},
};

export interface GuardScope {
  readonly key: string;
  readonly name: string;
  readonly uses: (instanceId: string) => boolean;
}
export interface GuardInputs {
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly scopes: ReadonlyArray<GuardScope>;
  /** A company's say about its own workspace, by workspace key. None until a relay sends it. */
  readonly policies: Readonly<Record<string, CompanyUsagePolicy | undefined>>;
}
export interface GuardFired {
  readonly kind: UsageThresholdKind;
  readonly accountKey: string;
  readonly percent: number;
  readonly workspaceIds: ReadonlyArray<string>;
  /** When the window that fired ends, if it says. */
  readonly resetsAt?: string;
}
export interface Evaluation {
  readonly data: GuardData;
  readonly accounts: ReadonlyArray<UsageGuardAccountView>;
  readonly fired: ReadonlyArray<GuardFired>;
  /** instance id to account key, for the stop check. */
  readonly accountOf: ReadonlyMap<string, string>;
}

export const isoOf = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));

export const sameData = (left: unknown, right: unknown) =>
  JSON.stringify(left) === JSON.stringify(right);

const nonEmpty = <T>(record: Readonly<Record<string, T>>) => Object.keys(record).length > 0;

export function evaluateGuard(input: {
  readonly inputs: GuardInputs;
  readonly data: GuardData;
  readonly nowMs: number;
}): Evaluation {
  const { inputs, nowMs } = input;
  const keys = accountKeysOf(inputs.providers.filter((provider) => provider.enabled));
  const groups = new Map<string, ServerProvider[]>();
  for (const provider of inputs.providers) {
    const key = keys.get(provider.instanceId);
    if (key !== undefined) groups.set(key, [...(groups.get(key) ?? []), provider]);
  }
  // An account the providers do not list now (still starting up, or removed) keeps what it held
  // until each window ends, so a restart never lets held work through.
  const marks: Record<string, Record<string, ByWindow<Marks>>> = {};
  const stops: Record<string, Record<string, ByWindow<Stop>>> = {};
  for (const [account, byWorkspace] of Object.entries(input.data.stops)) {
    if (groups.has(account)) continue;
    for (const [workspace, byWindow] of Object.entries(byWorkspace)) {
      const live = Object.fromEntries(
        Object.entries(byWindow).filter(
          ([, stop]) => stop.resetsAt === undefined || nowMs < Date.parse(stop.resetsAt),
        ),
      );
      if (nonEmpty(live)) (stops[account] ??= {})[workspace] = live;
    }
  }
  for (const [account, byWorkspace] of Object.entries(input.data.marks))
    if (!groups.has(account)) marks[account] = byWorkspace;
  const accounts: UsageGuardAccountView[] = [];
  const fired: GuardFired[] = [];

  for (const [accountKey, members] of groups) {
    const first = members[0]!;
    // Agent decision: instances of one account may report at different times; the newest reading counts.
    const reading: Reading = newestReading(
      members.map((member) => readUsage(member.usageLimits, nowMs, member.driver)),
    );
    const using = inputs.scopes.filter((scope) =>
      members.some((member) => scope.uses(member.instanceId)),
    );
    const readOnly = using.some((scope) =>
      isProvidedByCompany(inputs.policies[scope.key], accountKey),
    );
    const saved = input.data.settings[accountKey];
    const enabled = readOnly || saved?.enabled === true;
    const thresholds = readOnly ? {} : (saved?.thresholds ?? {});
    const views: UsageGuardAccountView["workspaces"][number][] = [];
    const firedHere = new Map<
      UsageThresholdKind,
      { workspaces: string[]; percent: number; resetsAt?: string | undefined }
    >();
    const instanceIds = members.map((member) => String(member.instanceId));

    for (const scope of using) {
      // Turning the person's own guard off never lifts a cap the company set for its workspace.
      const bound = companyThresholdsFor(inputs.policies[scope.key], accountKey) !== undefined;
      if (!enabled && !bound) {
        views.push({
          workspaceId: scope.key,
          name: scope.name,
          effective: {},
          companySet: [],
          state: "off",
        });
        continue;
      }
      const { effective, companySet } = effectiveThresholds(
        enabled ? thresholds : {},
        inputs.policies[scope.key],
        accountKey,
      );
      const oldMarks = input.data.marks[accountKey]?.[scope.key] ?? {};
      const oldStops = input.data.stops[accountKey]?.[scope.key] ?? {};
      const newMarks: Record<string, Marks> = {};
      const newStops: Record<string, Stop> = {};
      if (reading.kind === "percent") {
        for (const window of reading.windows) {
          const crossed = crossings({
            window,
            effective,
            marks: oldMarks[window.id] ?? {},
            nowMs,
          });
          if (Object.keys(crossed.marks).length) newMarks[window.id] = crossed.marks;
          for (const kind of crossed.fired) {
            const entry = firedHere.get(kind) ?? { workspaces: [], percent: 0 };
            if (!entry.workspaces.includes(scope.key)) entry.workspaces.push(scope.key);
            if (window.percent >= entry.percent) entry.resetsAt = window.resetsAt;
            entry.percent = Math.max(entry.percent, window.percent);
            firedHere.set(kind, entry);
          }
          const latched = oldStops[window.id];
          const stillHeld =
            effective.stop !== undefined &&
            (crossed.fired.includes("stop") ||
              (latched !== undefined &&
                (latched.resetsAt === undefined
                  ? window.percent >= effective.stop
                  : nowMs < Date.parse(latched.resetsAt))));
          if (stillHeld)
            newStops[window.id] =
              crossed.fired.includes("stop") || latched === undefined
                ? {
                    driver: first.driver,
                    windowId: window.id,
                    ...(window.modelIds === undefined ? {} : { modelIds: window.modelIds }),
                    ...(window.providerIds === undefined
                      ? {}
                      : { providerIds: window.providerIds }),
                    since: isoOf(nowMs),
                    ...(window.resetsAt === undefined ? {} : { resetsAt: window.resetsAt }),
                    instanceIds,
                  }
                : { ...latched, instanceIds };
        }
      }
      // A window no reading lists now stays latched until its own reset time, or until usage is read again.
      for (const [id, held] of Object.entries(oldMarks)) {
        if (reading.kind === "percent" && reading.windows.some((w) => w.id === id)) continue;
        const kept = Object.fromEntries(
          USAGE_THRESHOLD_KINDS.flatMap((kind) =>
            effective[kind] !== undefined && keepAbsent(reading, held[kind], nowMs)
              ? [[kind, held[kind]]]
              : [],
          ),
        ) as Marks;
        if (Object.keys(kept).length) newMarks[id] = kept;
      }
      for (const [id, stop] of Object.entries(oldStops))
        if (
          !(id in newStops) &&
          effective.stop !== undefined &&
          (reading.kind !== "percent" || reading.windows.every((w) => w.id !== id)) &&
          keepAbsent(reading, stop, nowMs)
        )
          newStops[id] = stop;
      if (nonEmpty(newMarks)) (marks[accountKey] ??= {})[scope.key] = newMarks;
      if (nonEmpty(newStops)) (stops[accountKey] ??= {})[scope.key] = newStops;
      views.push({
        workspaceId: scope.key,
        name: scope.name,
        effective,
        companySet,
        state: nonEmpty(newStops)
          ? "stopped"
          : reading.kind !== "percent"
            ? "unreadable"
            : nonEmpty(newMarks)
              ? "warned"
              : "normal",
      });
    }

    for (const kind of USAGE_THRESHOLD_KINDS) {
      const entry = firedHere.get(kind);
      if (entry)
        fired.push({
          kind,
          accountKey,
          percent: entry.percent,
          workspaceIds: entry.workspaces,
          ...(entry.resetsAt === undefined ? {} : { resetsAt: entry.resetsAt }),
        });
    }
    // The guard reads only what the gated drivers publish. It passes on that one still needs the
    // person's OK, so the screen can offer T3's own prompt.
    const needsAccess = members.flatMap((member) =>
      member.usageLimits?.needsUsageAccess ? [member.instanceId] : [],
    );
    accounts.push({
      accountKey,
      driver: first.driver,
      label: first.displayName ?? first.driver,
      enabled,
      thresholds,
      readOnly,
      reading:
        reading.kind === "percent"
          ? {
              kind: "percent",
              percent: reading.percent,
              checkedAt: reading.checkedAt,
              ...(reading.resetsAt === undefined ? {} : { resetsAt: reading.resetsAt }),
            }
          : { kind: "unreadable", ...(reading.checkedAt ? { checkedAt: reading.checkedAt } : {}) },
      ...(reading.kind !== "percent" && needsAccess.length
        ? { needsUsageAccess: needsAccess }
        : {}),
      workspaces: views,
    });
  }
  return {
    data: { ...input.data, marks, stops },
    accounts,
    fired,
    accountOf: keys,
  };
}

/** A mark or stop whose window is not in the current reading: kept until it ends, or while unreadable. */
function keepAbsent(
  reading: Reading,
  held: { readonly resetsAt?: string } | undefined,
  nowMs: number,
) {
  if (held === undefined) return false;
  if (held.resetsAt === undefined) return reading.kind !== "percent";
  return nowMs < Date.parse(held.resetsAt);
}
