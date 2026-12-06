// Banneret Hub: the usage guard's rules as pure functions. Percentages only; nothing here reads a
// provider or a file, so every rule is tested with fixed inputs.
import {
  USAGE_THRESHOLD_KINDS,
  type CompanyUsagePolicy,
  type ServerProvider,
  type ServerProviderUsageLimits,
  type UsageThresholdKind,
  type UsageThresholds,
} from "@t3tools/contracts";

/** One usage window that still describes the account. */
export type CountedWindow = {
  readonly id: string;
  readonly percent: number;
  readonly resetsAt?: string;
  readonly modelIds?: ReadonlyArray<string>;
  readonly providerIds?: ReadonlyArray<string>;
};
/** One reading of an account: its counting windows, newest probe. Highest percent shown. */
export type Measured = {
  readonly kind: "percent";
  readonly percent: number;
  readonly windowId: string;
  readonly resetsAt?: string;
  readonly checkedAt: string;
  readonly windows: ReadonlyArray<CountedWindow>;
};
export type Unreadable = { readonly kind: "unreadable"; readonly checkedAt?: string };
export type Reading = Measured | Unreadable;

/**
 * Agent decision: one account is what T3's usage display calls one: the driver with the sign-in
 * email (and the provider workspace), else the credential fingerprint. Instances of the same
 * account share one guard. An instance with neither stands alone. This mirrors the display's
 * resolver in packages/shared/src/usageLimits.ts, which is not exported.
 */
export function accountKeysOf(
  providers: ReadonlyArray<Pick<ServerProvider, "instanceId" | "driver" | "auth" | "usageLimits">>,
): Map<string, string> {
  const base = (provider: (typeof providers)[number]) => {
    const email = provider.auth.email?.trim().toLowerCase();
    if (email) return `${provider.driver}:${email}`;
    const fingerprint = provider.usageLimits?.credentialFingerprint;
    return fingerprint ? `${provider.driver}:credential:${fingerprint}` : null;
  };
  const workspaces = new Map<string, Set<string>>();
  for (const provider of providers) {
    const key = base(provider);
    const workspace = provider.auth.workspaceId;
    if (key && workspace) workspaces.set(key, (workspaces.get(key) ?? new Set()).add(workspace));
  }
  return new Map(
    providers.map((provider) => {
      const key = base(provider);
      const workspace = provider.auth.workspaceId;
      const known = key ? workspaces.get(key) : undefined;
      const resolved = !key
        ? null
        : workspace
          ? `${key}:${workspace}`
          : !known
            ? key
            : known.size === 1
              ? `${key}:${[...known][0]}`
              : null;
      return [provider.instanceId, resolved ?? String(provider.instanceId)];
    }),
  );
}

/**
 * Agent decision: usage cannot be read when T3 has no reading, reports the probe as unavailable
 * (even with the last bars kept), still needs the person's access, or has no window that still
 * counts. The guard never guesses from older readings. A window past its reset time no longer
 * describes the account, and a Codex credit window counts only for plans without plan windows.
 */
export function readUsage(
  limits: ServerProviderUsageLimits | undefined,
  nowMs: number,
  driver?: string,
): Reading {
  if (!limits || limits.unavailable || limits.needsUsageAccess)
    return { kind: "unreadable", ...(limits ? { checkedAt: limits.checkedAt } : {}) };
  const planWindows = limits.windows.some(
    (window) => window.id === "primary" || window.id === "secondary",
  );
  const windows = limits.windows.flatMap((window): CountedWindow[] => {
    if (!Number.isFinite(window.usedPercent)) return [];
    if (driver === "codex" && window.id === "individual" && planWindows) return [];
    const resets = window.resetsAt === undefined ? Number.NaN : Date.parse(window.resetsAt);
    if (Number.isFinite(resets) && resets <= nowMs) return [];
    return [
      {
        id: window.id,
        percent: window.usedPercent,
        ...(window.resetsAt === undefined ? {} : { resetsAt: window.resetsAt }),
        ...(window.modelIds === undefined ? {} : { modelIds: window.modelIds }),
        ...(window.providerIds === undefined ? {} : { providerIds: window.providerIds }),
      },
    ];
  });
  const top = windows.reduce<CountedWindow | undefined>(
    (best, window) => (best === undefined || window.percent > best.percent ? window : best),
    undefined,
  );
  if (!top) return { kind: "unreadable", checkedAt: limits.checkedAt };
  return {
    kind: "percent",
    percent: top.percent,
    windowId: top.id,
    ...(top.resetsAt === undefined ? {} : { resetsAt: top.resetsAt }),
    checkedAt: limits.checkedAt,
    windows,
  };
}

/** Which of an account's readings is newest; unreadable ones lose to any readable one. */
export function newestReading(readings: ReadonlyArray<Reading>): Reading {
  const readable = readings.filter((reading): reading is Measured => reading.kind === "percent");
  if (readable.length === 0) return readings[0] ?? { kind: "unreadable" };
  return readable.reduce((best, reading) =>
    Date.parse(reading.checkedAt) > Date.parse(best.checkedAt) ? reading : best,
  );
}

/** Where a stop's window applies, as saved with the stop. Mirrors T3's per-driver model pools. */
export interface WindowScope {
  readonly driver: string;
  readonly windowId: string;
  readonly modelIds?: ReadonlyArray<string>;
  readonly providerIds?: ReadonlyArray<string>;
}

/** Whether a window's stop holds work for `model`. Account-wide windows hold every model. */
export function windowAppliesToModel(scope: WindowScope, model: string): boolean {
  if (scope.modelIds !== undefined && !scope.modelIds.includes(model)) return false;
  if (scope.providerIds !== undefined && !scope.providerIds.includes(model.split("/")[0] ?? ""))
    return false;
  switch (scope.driver) {
    case "cursor": {
      if (scope.windowId === "totalPercentUsed") return true;
      const auto = /^(auto|default|grok|composer)/.test(model);
      return auto ? scope.windowId === "autoPercentUsed" : scope.windowId === "apiPercentUsed";
    }
    case "antigravity": {
      const family = model.match(/^(gemini|claude|gpt)-/)?.[1];
      const pool = scope.windowId.match(/^(gemini|3p)-/)?.[1];
      return (
        pool === undefined || family === undefined || (pool === "gemini") === (family === "gemini")
      );
    }
    case "opencode":
      return !scope.windowId.startsWith("go_") || model.startsWith("opencode-go/");
    default:
      return true;
  }
}

const lower = (own: number | undefined, company: number | undefined) =>
  own === undefined ? company : company === undefined ? own : Math.min(own, company);

/** A company's value for one account in its workspace: the all-accounts value, lowered by the account's own. */
export function companyThresholdsFor(
  policy: CompanyUsagePolicy | undefined,
  accountKey: string,
): UsageThresholds | undefined {
  if (!policy) return undefined;
  const result: { -readonly [K in UsageThresholdKind]?: number } = {};
  for (const kind of USAGE_THRESHOLD_KINDS) {
    const value = lower(policy.thresholds?.[kind], policy.accounts?.[accountKey]?.[kind]);
    if (value !== undefined) result[kind] = value;
  }
  return Object.keys(result).length ? result : undefined;
}

export const isProvidedByCompany = (policy: CompanyUsagePolicy | undefined, accountKey: string) =>
  policy?.provided?.includes(accountKey) === true;

/**
 * A workspace's thresholds for an account: the lower of the person's and the company's. A company
 * can lower one or add one the account lacks, never raise or remove one. An account the company
 * provides has only the company's. `companySet` lists the kinds where the company's value applies.
 */
export function effectiveThresholds(
  own: UsageThresholds,
  policy: CompanyUsagePolicy | undefined,
  accountKey: string,
): { effective: UsageThresholds; companySet: UsageThresholdKind[] } {
  const company = companyThresholdsFor(policy, accountKey);
  const base = isProvidedByCompany(policy, accountKey) ? {} : own;
  const effective: { -readonly [K in UsageThresholdKind]?: number } = {};
  const companySet: UsageThresholdKind[] = [];
  for (const kind of USAGE_THRESHOLD_KINDS) {
    const value = lower(base[kind], company?.[kind]);
    if (value === undefined) continue;
    effective[kind] = value;
    if (company?.[kind] !== undefined && company[kind] === value) companySet.push(kind);
  }
  return { effective, companySet };
}

/** A threshold that fired in a window and has not armed again. `resetsAt` ends the window. */
export type Mark = { readonly resetsAt?: string };
export type Marks = { readonly [K in UsageThresholdKind]?: Mark };

/**
 * Each threshold fires once per window and latches until that window resets, even if usage falls
 * back below it. A window with no reset time re-arms when its percent falls below the threshold.
 * A threshold the account no longer has is dropped.
 */
export function crossings(input: {
  readonly window: Pick<CountedWindow, "percent" | "resetsAt">;
  readonly effective: UsageThresholds;
  readonly marks: Marks;
  readonly nowMs: number;
}): { fired: UsageThresholdKind[]; marks: Marks } {
  const { percent, resetsAt } = input.window;
  const fired: UsageThresholdKind[] = [];
  const marks: { -readonly [K in UsageThresholdKind]?: Mark } = {};
  for (const kind of USAGE_THRESHOLD_KINDS) {
    const threshold = input.effective[kind];
    let mark = input.marks[kind];
    if (threshold === undefined) continue;
    if (mark !== undefined) {
      const over =
        mark.resetsAt === undefined
          ? percent < threshold
          : input.nowMs >= Date.parse(mark.resetsAt);
      if (!over) {
        marks[kind] = mark;
        continue;
      }
      mark = undefined;
    }
    if (percent < threshold) continue;
    fired.push(kind);
    marks[kind] = resetsAt === undefined ? {} : { resetsAt };
  }
  return { fired, marks };
}
