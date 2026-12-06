// Banneret Hub: one pass of the usage guard over fixed inputs. It decides what fired, what is
// stopped and what each view shows; the service around it reads providers and saves the result.
import {
  USAGE_THRESHOLD_KINDS,
  type CompanyUsagePolicy,
  type ServerProvider,
  type UsageGuardAccountView,
  type UsageThresholdKind,
  type UsageThresholds,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import {
  accountKeyOf,
  crossings,
  effectiveThresholds,
  isProvidedByCompany,
  readUsage,
  type Marks,
  type Reading,
} from "./rules.ts";

export interface Stop {
  readonly since: string;
  readonly resetsAt?: string;
}
/** What the guard keeps between passes. Marks and stops are per account, then per workspace. */
export interface GuardData {
  readonly settings: Readonly<Record<string, { enabled: boolean; thresholds: UsageThresholds }>>;
  readonly marks: Readonly<Record<string, Readonly<Record<string, Marks>>>>;
  readonly stops: Readonly<Record<string, Readonly<Record<string, Stop>>>>;
}
export const emptyGuardData: GuardData = { settings: {}, marks: {}, stops: {} };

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

const withoutKey = <T>(record: Readonly<Record<string, T>>, key: string) =>
  Object.fromEntries(Object.entries(record).filter(([name]) => name !== key));

export function evaluateGuard(input: {
  readonly inputs: GuardInputs;
  readonly data: GuardData;
  readonly nowMs: number;
}): Evaluation {
  const { inputs, nowMs } = input;
  const groups = new Map<string, ServerProvider[]>();
  for (const provider of inputs.providers) {
    if (!provider.enabled) continue;
    const key = accountKeyOf(provider);
    groups.set(key, [...(groups.get(key) ?? []), provider]);
  }
  let settings = input.data.settings;
  let marks = input.data.marks;
  let stops = input.data.stops;
  const accounts: UsageGuardAccountView[] = [];
  const fired: GuardFired[] = [];
  const accountOf = new Map<string, string>();

  for (const [accountKey, members] of groups) {
    for (const member of members) accountOf.set(member.instanceId, accountKey);
    const first = members[0]!;
    const readings = members.map((member): Reading => readUsage(member.usageLimits, nowMs));
    const reading = readings.find((entry) => entry.kind === "percent") ?? readings[0]!;
    const using = inputs.scopes.filter((scope) =>
      members.some((member) => scope.uses(member.instanceId)),
    );
    const readOnly = using.some((scope) =>
      isProvidedByCompany(inputs.policies[scope.key], accountKey),
    );
    const saved = settings[accountKey];
    const enabled = readOnly || saved?.enabled === true;
    const thresholds = readOnly ? {} : (saved?.thresholds ?? {});
    const views: UsageGuardAccountView["workspaces"][number][] = [];
    const firedHere = new Map<UsageThresholdKind, string[]>();

    const accountMarks: Record<string, Marks> = {};
    const accountStops: Record<string, Stop> = {};
    if (enabled) {
      for (const scope of using) {
        const { effective, companySet } = effectiveThresholds(
          thresholds,
          inputs.policies[scope.key],
          accountKey,
        );
        let stop = stops[accountKey]?.[scope.key];
        // A stop ends when its window resets or the used percent falls below the stop threshold.
        if (stop) {
          const passed = stop.resetsAt !== undefined && nowMs >= Date.parse(stop.resetsAt);
          const below =
            reading.kind === "percent" &&
            (effective.stop === undefined || reading.percent < effective.stop);
          if (passed || below) stop = undefined;
        }
        const crossed = crossings({
          reading,
          effective,
          marks: marks[accountKey]?.[scope.key] ?? {},
          nowMs,
        });
        if (crossed.fired.includes("stop") && reading.kind === "percent")
          stop = {
            since: isoOf(nowMs),
            ...(reading.resetsAt === undefined ? {} : { resetsAt: reading.resetsAt }),
          };
        for (const kind of crossed.fired)
          firedHere.set(kind, [...(firedHere.get(kind) ?? []), scope.key]);
        if (Object.keys(crossed.marks).length) accountMarks[scope.key] = crossed.marks;
        if (stop) accountStops[scope.key] = stop;
        views.push({
          workspaceId: scope.key,
          name: scope.name,
          effective,
          companySet,
          state: stop
            ? "stopped"
            : reading.kind !== "percent"
              ? "unreadable"
              : Object.keys(crossed.marks).length
                ? "warned"
                : "normal",
        });
      }
    } else {
      for (const scope of using)
        views.push({
          workspaceId: scope.key,
          name: scope.name,
          effective: {},
          companySet: [],
          state: "off",
        });
    }
    marks = Object.keys(accountMarks).length
      ? { ...marks, [accountKey]: accountMarks }
      : withoutKey(marks, accountKey);
    stops = Object.keys(accountStops).length
      ? { ...stops, [accountKey]: accountStops }
      : withoutKey(stops, accountKey);

    for (const kind of USAGE_THRESHOLD_KINDS) {
      const workspaceIds = firedHere.get(kind);
      if (workspaceIds && reading.kind === "percent")
        fired.push({ kind, accountKey, percent: reading.percent, workspaceIds });
    }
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
      workspaces: views,
    });
  }
  // An account nobody lists any more keeps its settings but holds nothing.
  for (const key of Object.keys(marks)) if (!groups.has(key)) marks = withoutKey(marks, key);
  for (const key of Object.keys(stops)) if (!groups.has(key)) stops = withoutKey(stops, key);
  return { data: { settings, marks, stops }, accounts, fired, accountOf };
}
