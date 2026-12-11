// Banneret Hub: what a restart will stop, shown in the update dialog under each machine row
// (PRD-MACH-restart-keeps-background-jobs R6).
import type { BanneretRestartImpact } from "@t3tools/contracts";
import { CircleCheckIcon } from "lucide-react";

import { totalRestartImpact } from "../components/sidebar/updateEverything.logic";
import { toastManager } from "../components/ui/toast";
import { mayStopWork, type RestartReading, type RestartReadings } from "./restartImpact.logic";

export const STOP_AND_UPDATE = "Stop work and update";
export const COUNTING_WORK = "Counting running work…";

/** Cancelling a restart that had work to stop says that nothing happened. */
export function noteRestartCancelled(readings: RestartReadings | undefined) {
  if (!mayStopWork(readings)) return;
  toastManager.add({
    type: "info",
    title: "Nothing changed",
    description: "No machine was updated or restarted.",
  });
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function listed(impact: BanneretRestartImpact) {
  const parts = [
    impact.replies > 0 ? count(impact.replies, "reply", "replies") : null,
    impact.terminalCommands > 0
      ? count(impact.terminalCommands, "terminal command", "terminal commands")
      : null,
    impact.otherProcesses > 0
      ? count(impact.otherProcesses, "other process", "other processes")
      : null,
  ].filter((part) => part !== null);
  const last = parts.pop();
  return parts.length > 0 ? `${parts.join(", ")} and ${last}` : last;
}

export function RestartImpactLine({ reading }: { readonly reading: RestartReading }) {
  const stops = reading !== "checking" && reading !== null ? listed(reading) : undefined;
  return (
    <span
      className={`col-span-full pt-0.5 text-xs ${
        stops !== undefined || reading === null ? "text-warning" : "text-muted-foreground"
      }`}
    >
      {reading === "checking"
        ? "Checking what's running…"
        : reading === null
          ? "Count unavailable. This machine didn't answer, so work may be running."
          : stops !== undefined
            ? `Stops ${stops}, in ${count(reading.threads, "thread", "threads")}`
            : "Nothing running"}
    </span>
  );
}

/** Jobs that survive the restart. */
export function RestartKeptJobs({ jobs }: { readonly jobs: number }) {
  return (
    <p className="flex items-center gap-2 pt-3 text-muted-foreground text-xs">
      <CircleCheckIcon className="size-3.5 shrink-0" aria-hidden />
      {count(jobs, "job keeps", "jobs keep")} running through the restart.
    </p>
  );
}

/** The footer line: everything that would stop, and any machine that could not be counted. */
export function RestartImpactSummary({
  machines,
}: {
  readonly machines: ReadonlyArray<{
    readonly label: string;
    readonly impact: BanneretRestartImpact | null;
  }>;
}) {
  const total = totalRestartImpact(machines);
  if (!total.defaultToCancel) return null;
  return (
    <p className="self-center text-sm text-warning max-sm:order-1 max-sm:text-center sm:flex-1">
      {[
        ...(total.stops > 0
          ? [
              `${count(total.stops, "thing", "things")} in ${count(total.threads, "thread", "threads")} will stop.`,
            ]
          : []),
        ...total.uncounted.map((label) => `${label} couldn't be counted.`),
      ].join(" ")}
    </p>
  );
}
