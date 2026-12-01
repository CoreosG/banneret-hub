// Fork UI kit: an empty section collapsed to one dashed line.
import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "../../lib/utils";

/** "Nothing stuck. Stuck items appear here." with `fact` in bold. */
export function QuietLine(props: {
  readonly fact: string;
  readonly hint?: ReactNode;
  readonly icon?: LucideIcon;
  /** The one thing to do about it, at the end of the line. */
  readonly action?: ReactNode;
  readonly className?: string;
}) {
  const Icon = props.icon;
  return (
    <div
      data-slot="quiet-line"
      className={cn(
        "flex min-w-0 items-center gap-2 rounded-lg border border-dashed px-3 py-2 text-muted-foreground text-xs",
        props.action !== undefined && "min-h-10 py-1.5 pe-2",
        props.className,
      )}
    >
      {Icon === undefined ? null : <Icon aria-hidden className="size-3.5 shrink-0" />}
      <p className="min-w-0">
        <span className="font-semibold text-foreground">{props.fact}</span>
        {props.hint === undefined ? null : <> {props.hint}</>}
      </p>
      {props.action === undefined ? null : <span className="ms-auto shrink-0">{props.action}</span>}
    </div>
  );
}
