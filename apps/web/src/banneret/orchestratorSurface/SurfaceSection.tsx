// Banneret Hub: a collapsible section of the Orchestrator surface. A folded section keeps a one-line
// summary in its header, so a problem stays visible when the section is closed.
import { AlertTriangleIcon, ChevronDownIcon, InfoIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "../../lib/utils";

/** A line of explanation inside a section. */
export function SurfaceNote(props: { readonly children: ReactNode; readonly icon?: boolean }) {
  return (
    <p className="flex items-start gap-1.5 px-1 py-1 text-muted-foreground text-xs leading-4.5">
      {props.icon ? <InfoIcon aria-hidden className="mt-0.5 size-3 shrink-0" /> : null}
      <span>{props.children}</span>
    </p>
  );
}

export function SurfaceSection(props: {
  readonly id: string;
  readonly title: string;
  readonly count?: number | undefined;
  readonly summary?: string | undefined;
  readonly warn?: boolean | undefined;
  readonly problem?: string | undefined;
  readonly folded: boolean;
  readonly onToggle: () => void;
  readonly children: ReactNode;
}) {
  const bodyId = `orchestrator-section-${props.id}`;
  return (
    <section data-section={props.id} className="border-b last:border-b-0">
      <button
        type="button"
        aria-expanded={!props.folded}
        aria-controls={bodyId}
        onClick={props.onToggle}
        className="flex h-9 w-full cursor-pointer items-center gap-1.5 px-2.5 text-left font-semibold text-sm hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
      >
        <ChevronDownIcon
          aria-hidden
          className={cn(
            "size-3 shrink-0 text-muted-foreground transition-transform",
            props.folded && "-rotate-90",
          )}
        />
        <span className="min-w-0 truncate">{props.title}</span>
        {props.count === undefined ? null : (
          <span className="font-medium text-muted-foreground text-xs tabular-nums">
            {props.count}
          </span>
        )}
        {props.summary ? (
          <span
            className={cn(
              "ml-auto flex min-w-0 shrink items-center gap-1 truncate font-medium text-muted-foreground text-xs",
              props.warn && "text-warning-foreground",
            )}
          >
            {props.warn ? <AlertTriangleIcon aria-hidden className="size-3 shrink-0" /> : null}
            <span className="truncate">{props.summary}</span>
          </span>
        ) : null}
      </button>
      {props.problem && (
        <p role="alert" className="px-2.5 pb-2 text-destructive-foreground text-xs wrap-anywhere">
          {props.problem}
        </p>
      )}
      {props.folded ? null : (
        <div id={bodyId} className="px-1.5 pb-2">
          {props.children}
        </div>
      )}
    </section>
  );
}
