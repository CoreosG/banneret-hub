// Banneret Hub: what the Setup tab says about machines, access and rules, as pure functions of the server's
// reading. Nothing here is guessed: a value the server did not send is not shown.
import type { SetupAccess, SetupMachine, SetupRule } from "@t3tools/contracts";

/** A load or disk percentage at or above this is drawn as a warning. */
export const HOT_PERCENT = 85;

const MINUTE = 60_000;
/** "2 h", "3 days", "under a minute": how far a time is from now, without a direction. */
function span(ms: number): string {
  const minutes = Math.round(Math.abs(ms) / MINUTE);
  if (minutes < 1) return "under a minute";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h`;
  return `${Math.round(hours / 24)} days`;
}
const ago = (at: string, now: number) => `${span(now - Date.parse(at))} ago`;
const until = (at: string, now: number) => `in ${span(Date.parse(at) - now)}`;

/** What an offline machine adds to its "Offline" tag; an online one adds nothing. */
export const machineMeta = (machine: SetupMachine, now: number) =>
  machine.online
    ? ""
    : machine.offlineSince === null
      ? "Offline"
      : `Offline since ${ago(machine.offlineSince, now)}`;

export const machineProblem = (machine: SetupMachine) =>
  !machine.online ||
  machine.warning !== null ||
  (machine.loadPercent ?? 0) >= HOT_PERCENT ||
  (machine.diskPercent ?? 0) >= HOT_PERCENT;

export function machinesSummary(machines: ReadonlyArray<SetupMachine>) {
  const online = machines.filter((machine) => machine.online).length;
  return {
    text: `${online} of ${machines.length} online`,
    warn: machines.some(machineProblem),
  };
}

export const MACHINE_GROUPS = [
  { group: "company", title: "Company machines" },
  { group: "own", title: "Your own devices" },
] as const;

/** "full-access" reads "Full access". */
const accessWord = (access: string) => {
  const words = access.replaceAll("-", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
};

export function accessMeta(entry: SetupAccess, now: number): string {
  if (entry.direction === "reached") return "Can reach this workspace · no expiry";
  const parts = [entry.access === null ? null : accessWord(entry.access)];
  if (entry.state === "expired")
    parts.push(entry.expiresAt === null ? "expired" : `expired ${ago(entry.expiresAt, now)}`);
  else {
    if (entry.state === "unreachable") parts.push("can't be reached now");
    if (entry.expiresAt !== null) parts.push(`expires ${until(entry.expiresAt, now)}`);
  }
  return parts.filter((part) => part !== null).join(" · ");
}

/** Says exactly what removing an access entry takes away, for the person to confirm. */
export const removalWords = (entry: SetupAccess) =>
  entry.ref.type === "link"
    ? `This removes the link to ${entry.title}. This machine will no longer reach it.`
    : `This removes the grant for ${entry.title}. It will no longer reach this workspace.`;

export const ACCESS_GROUPS = [
  { direction: "reach", title: "This orchestrator can reach" },
  { direction: "reached", title: "Can reach this workspace" },
] as const;

export function accessSummary(access: ReadonlyArray<SetupAccess>) {
  const expired = access.filter((entry) => entry.state === "expired").length;
  return { text: expired > 0 ? `${expired} expired` : "", warn: expired > 0 };
}

const RULE_SOURCES: ReadonlyArray<SetupRule["source"]> = [
  "Company",
  "Project",
  "Personal",
  "Built-in",
];

/** The sources the rules actually come from, in the panel's order. */
export const sourcesOf = (rules: ReadonlyArray<SetupRule>) =>
  RULE_SOURCES.filter((source) => rules.some((rule) => rule.source === source));

export function rulesSummary(rules: ReadonlyArray<SetupRule>) {
  const company = rules.filter((rule) => rule.source === "Company").length;
  return company > 0 ? `${company} set by Company workspace` : "";
}

export const setupProblemWord = (code: string | undefined, message: string | undefined) =>
  code === "not_person"
    ? "Only you can do this, from the Hub on your own machine."
    : code === "not_found"
      ? "That access is already gone."
      : code === "not_orchestrator"
        ? "This thread is no longer an orchestrator."
        : (message ?? "Could not remove that access.");
