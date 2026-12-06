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

/** One reading of an account: the highest used percent among its windows that still count. */
export type Measured = {
  readonly kind: "percent";
  readonly percent: number;
  readonly windowId: string;
  readonly resetsAt?: string;
  readonly checkedAt: string;
};
export type Unreadable = { readonly kind: "unreadable"; readonly checkedAt?: string };
export type Reading = Measured | Unreadable;

/**
 * Agent decision: an account is one sign-in. Instances that share a credential fingerprint are one
 * account; an instance without one stands alone.
 */
export const accountKeyOf = (
  provider: Pick<ServerProvider, "instanceId" | "driver" | "usageLimits">,
) =>
  provider.usageLimits?.credentialFingerprint
    ? `${provider.driver}:${provider.usageLimits.credentialFingerprint}`
    : String(provider.instanceId);

/**
 * Agent decision: usage cannot be read when T3 has no reading, reports the probe as unavailable
 * (even with the last bars kept), still needs the person's access, or has no window that applies
 * and has not yet reset. The guard never guesses from older readings.
 */
export function readUsage(
  limits: ServerProviderUsageLimits | undefined,
  nowMs: number,
  model?: string,
): Reading {
  if (!limits || limits.unavailable || limits.needsUsageAccess)
    return { kind: "unreadable", ...(limits ? { checkedAt: limits.checkedAt } : {}) };
  const counting = limits.windows.filter((window) => {
    if (!Number.isFinite(window.usedPercent)) return false;
    if (model !== undefined) {
      if (window.modelIds !== undefined && !window.modelIds.includes(model)) return false;
      if (
        window.providerIds !== undefined &&
        !window.providerIds.includes(model.split("/")[0] ?? "")
      )
        return false;
    }
    // A window past its reset time no longer describes the account.
    const resets = window.resetsAt === undefined ? Number.NaN : Date.parse(window.resetsAt);
    return !(Number.isFinite(resets) && resets <= nowMs);
  });
  const top = counting.reduce<(typeof counting)[number] | undefined>(
    (best, window) => (best === undefined || window.usedPercent > best.usedPercent ? window : best),
    undefined,
  );
  if (!top) return { kind: "unreadable", checkedAt: limits.checkedAt };
  return {
    kind: "percent",
    percent: top.usedPercent,
    windowId: top.id,
    ...(top.resetsAt === undefined ? {} : { resetsAt: top.resetsAt }),
    checkedAt: limits.checkedAt,
  };
}

const lower = (own: number | undefined, company: number | undefined) =>
  own === undefined ? company : company === undefined ? own : Math.min(own, company);

/** A company's value for one account in its workspace: the all-accounts value, lowered by the account's own. */
function companyThresholdsFor(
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
 * Each threshold fires once when the used percent reaches it and arms again when the percent
 * falls below it or the window it fired in resets. An unreadable account fires nothing and keeps
 * its marks.
 */
export function crossings(input: {
  readonly reading: Reading;
  readonly effective: UsageThresholds;
  readonly marks: Marks;
  readonly nowMs: number;
}): { fired: UsageThresholdKind[]; marks: Marks } {
  if (input.reading.kind !== "percent") return { fired: [], marks: input.marks };
  const { percent, resetsAt } = input.reading;
  const fired: UsageThresholdKind[] = [];
  const marks: { -readonly [K in UsageThresholdKind]?: Mark } = {};
  for (const kind of USAGE_THRESHOLD_KINDS) {
    const threshold = input.effective[kind];
    let mark = input.marks[kind];
    if (mark?.resetsAt !== undefined && input.nowMs >= Date.parse(mark.resetsAt)) mark = undefined;
    if (threshold === undefined || percent < threshold) continue;
    if (mark === undefined) {
      fired.push(kind);
      mark = resetsAt === undefined ? {} : { resetsAt };
    }
    marks[kind] = mark;
  }
  return { fired, marks };
}
