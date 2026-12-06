// Banneret Hub: what the Setup tab says about an orchestrator's mode, as pure functions of the server's
// status. The watcher is not an agent and uses no model usage; these lines never imply otherwise.
import type {
  OrchestratorWatchSettings,
  OrchestratorWatchStatus,
  OrchestratorWatchTrigger,
} from "@t3tools/contracts";
import { DEFAULT_ORCHESTRATOR_WATCH_SETTINGS } from "@t3tools/contracts";

export const CHECKS: ReadonlyArray<{
  readonly id: OrchestratorWatchTrigger;
  readonly label: string;
}> = [
  { id: "mentions", label: "Mentions" },
  { id: "asks", label: "Asks" },
  { id: "failingChecks", label: "Failing checks" },
  { id: "stuckTasks", label: "Stuck tasks" },
  { id: "approvals", label: "Approvals" },
  { id: "machineState", label: "Machine state" },
];
export const INTERVAL_CHOICES = [1, 5, 10, 15, 30] as const;
export const WAKE_CHOICES = [1, 2, 3, 4, 6, 8, 10, 15, 20, 30, 60] as const;

/** Wording for a time in the past ("2 min ago") or the future ("in 8 min"), or "None". */
function when(at: string | null, now: number): string {
  if (at === null) return "None";
  const ms = Date.parse(at) - now;
  if (!Number.isFinite(ms)) return "None";
  const minutes = Math.round(Math.abs(ms) / 60_000);
  const span =
    minutes < 1
      ? "under a minute"
      : minutes < 60
        ? `${minutes} min`
        : `${Math.round(minutes / 60)} h`;
  return ms >= 0 ? `in ${span}` : `${span} ago`;
}

export const WAITING_NOTE: Readonly<
  Record<NonNullable<OrchestratorWatchStatus["waiting"]>, string>
> = {
  quiet_hours: "Changes found in quiet hours are kept and sent as one wake when quiet hours end.",
  hourly_limit:
    "Changes found beyond the hourly cap are kept and sent as one wake when the limit lifts.",
  paused: "Pause new work is on, so wakes wait until you resume.",
};

export function scheduledRows(status: OrchestratorWatchStatus, now: number) {
  const proactive = status.settings.mode === "proactive";
  return [
    ["Last check", proactive ? when(status.lastCheckAt, now) : "None · Reactive"],
    ["Next check", proactive ? when(status.nextCheckAt, now) : "None"],
    [
      "Last wake",
      status.lastWakeAt === null
        ? "None"
        : `${when(status.lastWakeAt, now)}${status.lastWakeReason ? " · " + status.lastWakeReason : ""}`,
    ],
    ...(proactive
      ? ([
          ["Wakes this hour", `${status.wakesThisHour} of ${status.settings.maxWakesPerHour}`],
        ] as const)
      : []),
  ] as const;
}

export function scheduledSummary(status: OrchestratorWatchStatus, now: number) {
  return status.settings.mode === "proactive"
    ? `Next check ${when(status.nextCheckAt, now)}`
    : "No checks running";
}

export function checksSummary(settings: OrchestratorWatchSettings) {
  return `Every ${settings.intervalMinutes} min · ${settings.triggers.length} of ${CHECKS.length}`;
}

export function quietSummary(settings: OrchestratorWatchSettings) {
  const hours = settings.quietHours;
  return `${hours ? `${hours.start} to ${hours.end}` : "Quiet hours off"} · max ${settings.maxWakesPerHour} an hour`;
}

/** Settings after the mode changes. Turning Proactive on starts from what the server holds, with a check chosen. */
export function withMode(
  settings: OrchestratorWatchSettings,
  mode: OrchestratorWatchSettings["mode"],
): OrchestratorWatchSettings {
  if (mode === "reactive") return { ...settings, mode };
  return {
    ...settings,
    mode,
    triggers: settings.triggers.length
      ? settings.triggers
      : DEFAULT_ORCHESTRATOR_WATCH_SETTINGS.triggers,
  };
}

export function withCheck(
  settings: OrchestratorWatchSettings,
  check: OrchestratorWatchTrigger,
  on: boolean,
): OrchestratorWatchSettings {
  const rest = settings.triggers.filter((entry) => entry !== check);
  return { ...settings, triggers: on ? [...rest, check] : rest };
}

export const withQuietHours = (
  settings: OrchestratorWatchSettings,
  quietHours: OrchestratorWatchSettings["quietHours"],
): OrchestratorWatchSettings => ({ ...settings, quietHours });

/** The quiet hours a switch starts from, when none are set. */
export const DEFAULT_QUIET_HOURS = { start: "22:00", end: "07:00" } as const;

export const watchProblemWord = (code: string | undefined, message: string | undefined) =>
  code === "not_a_person"
    ? "Only you can change this, from the Hub."
    : code === "not_orchestrator"
      ? "This thread is no longer an orchestrator."
      : (message ?? "Could not change this orchestrator's mode.");
