// Banneret Hub: an account's used percent as a bar, with a tick for each threshold a workspace has
// (Warn, Switch, Stop). A stricter cap a company set shows dashed. Usage that cannot be read is said in
// words, never drawn as a bar or a guessed percent.
import type { UsageGuardAccountView } from "@t3tools/contracts";
import type { ReactNode } from "react";
import { cn } from "../../lib/utils";
import { shortLabel } from "./logic";

const TICK_LABELS = { warn: "Warn", switch: "Switch", stop: "Stop" } as const;

/** A used percent as a labelled meter. `children` are marks drawn over it. */
export function PercentBar({
  label,
  percent,
  fill = "bg-primary",
  children,
}: {
  label: string;
  percent: number;
  fill?: string;
  children?: ReactNode;
}) {
  return (
    <>
      <div className="flex items-baseline justify-between text-xs text-muted-foreground">
        <span>{label}</span>
        <span className="font-medium text-foreground tabular-nums">
          {`${Math.round(percent)}%`}
        </span>
      </div>
      <div
        role="meter"
        aria-label={`${label} usage`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(percent)}
        className="relative h-2.5 rounded-full bg-muted"
      >
        <div
          className={cn("h-full rounded-full", fill)}
          style={{ width: `${Math.min(100, percent)}%` }}
        />
        {children}
      </div>
    </>
  );
}

export function UsageBar({
  account,
  workspaceId,
}: {
  account: UsageGuardAccountView;
  workspaceId?: string | undefined;
}) {
  const view = account.workspaces.find((entry) => entry.workspaceId === workspaceId);
  const percent = account.reading.kind === "percent" ? account.reading.percent : null;
  const effective = view?.effective ?? account.thresholds;
  // Usage that cannot be read is said in words. A meter with no value would read as zero.
  if (percent === null)
    return (
      <p className="text-muted-foreground text-xs">
        {shortLabel(account)}: usage can't be read right now, so no percent is shown.
      </p>
    );
  return (
    <div className="space-y-1">
      <PercentBar
        label={shortLabel(account)}
        percent={percent}
        fill={
          view?.state === "stopped"
            ? "bg-destructive"
            : view?.state === "warned" || view?.state === "switched"
              ? "bg-warning"
              : "bg-primary"
        }
      >
        {(["warn", "switch", "stop"] as const).map((kind) => {
          const at = effective[kind];
          if (at === undefined) return null;
          const company = view?.companySet.includes(kind) === true;
          return (
            <span
              key={kind}
              data-tick={kind}
              aria-hidden
              className={cn(
                "absolute -top-0.5 -bottom-0.5 w-0.5 bg-foreground/70",
                company && "border-l border-dashed border-foreground bg-transparent",
              )}
              style={{ left: `${at}%` }}
            />
          );
        })}
      </PercentBar>
      <p className="text-2xs text-muted-foreground">
        {(["warn", "switch", "stop"] as const)
          .flatMap((kind) =>
            effective[kind] === undefined
              ? []
              : [
                  `${TICK_LABELS[kind]} ${effective[kind]}%${
                    view?.companySet.includes(kind) ? " (company)" : ""
                  }`,
                ],
          )
          .join(" · ") || "No thresholds set"}
      </p>
    </div>
  );
}
