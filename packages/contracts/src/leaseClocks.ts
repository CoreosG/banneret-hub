// oxlint-disable effecttsgo/global-date -- the shared fold converts supplied timestamps without reading a clock.
export const LEASE_TAKEOVER_FLAG = "lease_takeover";
/** The relay judges agent claims by its heartbeat facts, so it accepts takeovers of them too. */
export const LEASE_TAKEOVER_AGENT_FLAG = "lease_takeover_agent";
export const LEASE_TAKEOVER_PERMISSION = "leases.takeover";
export const LEASE_TAKEOVER_TOOL = "tasks_takeover";

export interface LeaseClockPolicy {
  readonly agent?: {
    readonly heartbeatSeconds: number;
    readonly staleSeconds: number;
    readonly expirySeconds: number;
  };
  readonly person?: {
    readonly staleDays: number;
    readonly expiryDays: number;
    /** ISO weekdays: Monday is 1 and Sunday is 7. */
    readonly weekdays: ReadonlyArray<number>;
    readonly timeZone: string;
  };
  readonly objectionSeconds: number;
}

export interface LeaseTakeoverNotice {
  readonly by: string;
  readonly deadline: string;
}

const record = (value: unknown) =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

const positive = (value: unknown, maximum: number): value is number =>
  typeof value === "number" && Number.isInteger(value) && value > 0 && value <= maximum;

const YEAR_SECONDS = 31_536_000;
const calendar = (timeZone: string) =>
  new Intl.DateTimeFormat("en-GB", {
    timeZone,
    calendar: "iso8601",
    numberingSystem: "latn",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
    fractionalSecondDigits: 3,
    hourCycle: "h23",
  });

export function readLeaseClockPolicy(value: unknown): LeaseClockPolicy | undefined {
  const clocks = record(value);
  if (!positive(clocks?.objectionSeconds, YEAR_SECONDS)) return undefined;
  const { agent, person, objectionSeconds } = clocks;
  const a = record(agent);
  const p = record(person);
  if (
    agent !== undefined &&
    (!a ||
      !positive(a.heartbeatSeconds, YEAR_SECONDS) ||
      !positive(a.staleSeconds, YEAR_SECONDS) ||
      !positive(a.expirySeconds, YEAR_SECONDS) ||
      a.expirySeconds <= a.staleSeconds)
  )
    return undefined;
  if (person !== undefined) {
    if (
      !p ||
      !positive(p.staleDays, 365) ||
      !positive(p.expiryDays, 365) ||
      p.expiryDays <= p.staleDays ||
      !Array.isArray(p.weekdays) ||
      p.weekdays.length < 1 ||
      p.weekdays.length > 7 ||
      new Set(p.weekdays).size !== p.weekdays.length ||
      !p.weekdays.every((value: unknown) => positive(value, 7)) ||
      typeof p.timeZone !== "string" ||
      !/^[A-Za-z][A-Za-z0-9_+/-]{0,99}$/.test(p.timeZone)
    )
      return undefined;
    try {
      calendar(p.timeZone);
    } catch {
      return undefined;
    }
  }
  return {
    ...(a ? { agent } : {}),
    ...(p ? { person } : {}),
    objectionSeconds,
  } as LeaseClockPolicy;
}

export function leaseTakeoverPolicy(capabilities: unknown): LeaseClockPolicy | undefined {
  const sections = record(capabilities)?.sections;
  if (!Array.isArray(sections)) return undefined;
  const board = sections.map(record).find((section) => section?.kind === "board");
  return Array.isArray(board?.flags) && board.flags.includes(LEASE_TAKEOVER_FLAG)
    ? readLeaseClockPolicy(record(board.params)?.leaseTakeover)
    : undefined;
}

const localTime = (format: Intl.DateTimeFormat, at: number) => {
  const parts = Object.fromEntries(
    format.formatToParts(at).map(({ type, value }) => [type, +value]),
  );
  return Date.UTC(
    parts.year!,
    parts.month! - 1,
    parts.day!,
    parts.hour!,
    parts.minute!,
    parts.second!,
    parts.fractionalSecond!,
  );
};

const DAY = 86_400_000;

/** The same local time on the Nth following working date. Across a gap, move forward by the gap. */
function addWorkingDays(
  at: number,
  count: number,
  weekdays: ReadonlyArray<number>,
  format: Intl.DateTimeFormat,
): number {
  let target = localTime(format, at);
  while (count > 0) {
    target += DAY;
    const weekday = new Date(target).getUTCDay() || 7;
    if (weekdays.includes(weekday)) count--;
  }
  const offsets = [target - DAY, target + DAY].map((sample) => localTime(format, sample) - sample);
  const candidates = offsets.map((offset) => target - offset);
  const matches = candidates.filter((candidate) => localTime(format, candidate) === target);
  return matches.length ? Math.min(...matches) : Math.max(...candidates);
}

type LeaseHolderKind = "agent" | "person" | "unknown";

export const leaseClock = (policy: LeaseClockPolicy) => {
  const { agent, person } = policy;
  const format = person && calendar(person.timeZone);
  return (kind: LeaseHolderKind, signal: number) => {
    if (kind === "agent" && agent) {
      return {
        staleAt: signal + agent.staleSeconds * 1000,
        expiresAt: signal + agent.expirySeconds * 1000,
      };
    }
    if (kind === "person" && person && format) {
      return {
        staleAt: addWorkingDays(signal, person.staleDays, person.weekdays, format),
        expiresAt: addWorkingDays(signal, person.expiryDays, person.weekdays, format),
      };
    }
  };
};

export const clockState = (
  now: number,
  deadline: { readonly staleAt: number; readonly expiresAt: number } | undefined,
) =>
  !deadline || now < deadline.staleAt ? "active" : now < deadline.expiresAt ? "stale" : "expired";

export function leaseHolderKind(agent: string | undefined): LeaseHolderKind {
  if (!agent || /^(?:hub$|person(?:-|$))/i.test(agent)) return "person";
  return /^(?:sandbox-|(?:agent|claude|codex|cursor|grok|opencode|antigravity|kiro|pi|muse|fx)(?:-|$))/i.test(
    agent,
  )
    ? "agent"
    : "unknown";
}
