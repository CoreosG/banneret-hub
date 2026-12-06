// Banneret Hub: an account's used percent as a bar, with a tick for each threshold a workspace has
// (Warn, Switch, Stop). A stricter cap a company set shows dashed. Usage that cannot be read shows an
// empty dashed bar and a dash, never a guessed percent.
import type { UsageGuardAccountView } from "@t3tools/contracts";
import { cn } from "../../lib/utils";
import { shortLabel } from "./logic";

const TICK_LABELS = { warn: "Warn", switch: "Switch", stop: "Stop" } as const;

export function UsageBar({
  account,
  workspaceId,
}: {
  account: UsageGuardAccountView;
  workspaceId: string;
}) {
  const view = account.workspaces.find((entry) => entry.workspaceId === workspaceId);
  const readable = account.reading.kind === "percent";
  const percent = account.reading.kind === "percent" ? account.reading.percent : null;
  const effective = view?.effective ?? {};
  return (
    <div className="space-y-1">
      <div className="flex items-baseline justify-between text-xs text-muted-foreground">
        <span>{shortLabel(account)}</span>
        <span className="font-medium text-foreground tabular-nums">
          {percent === null ? "n/a" : `${Math.round(percent)}%`}
        </span>
      </div>
      <div
        role="meter"
        aria-label={`${shortLabel(account)} usage`}
        aria-valuemin={0}
        aria-valuemax={100}
        {...(percent === null ? {} : { "aria-valuenow": Math.round(percent) })}
        className={cn(
          "relative h-2.5 rounded-full",
          readable ? "bg-muted" : "border border-dashed border-border bg-transparent",
        )}
      >
        {percent !== null && (
          <div
            className={cn(
              "h-full rounded-full",
              view?.state === "stopped"
                ? "bg-destructive"
                : view?.state === "warned" || view?.state === "switched"
                  ? "bg-warning"
                  : "bg-primary",
            )}
            style={{ width: `${Math.min(100, percent)}%` }}
          />
        )}
        {(["warn", "switch", "stop"] as const).map((kind) => {
          const at = effective[kind];
          if (at === undefined) return null;
          const company = view?.companySet.includes(kind) === true;
          return (
            <span
              key={kind}
              data-tick={kind}
              aria-label={`${TICK_LABELS[kind]} at ${at}%${company ? " (set by your company)" : ""}`}
              className={cn(
                "absolute -top-0.5 -bottom-0.5 w-0.5 bg-foreground/70",
                company && "border-l border-dashed border-foreground bg-transparent",
              )}
              style={{ left: `${at}%` }}
            />
          );
        })}
      </div>
      <p className="text-2xs text-muted-foreground">
        {(["warn", "switch", "stop"] as const)
          .flatMap((kind) =>
            effective[kind] === undefined ? [] : [`${TICK_LABELS[kind]} ${effective[kind]}%`],
          )
          .join(" · ") || "No thresholds set"}
      </p>
    </div>
  );
}
