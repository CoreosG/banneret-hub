import { ChevronDownIcon, ListChecksIcon } from "lucide-react";
import { useId, useState } from "react";
import { Button } from "../components/ui/button";
import { SourcedOpenItemCard } from "./orchestratorSurface/OpenItemCard";
import type { useInboxSummary } from "./useInboxSummary";

type Decisions = NonNullable<ReturnType<typeof useInboxSummary>["decisions"]>;

/** Keep private briefing text out of the inbox until the person asks to review it. */
export function OrchestratorDecisions({ decisions }: { readonly decisions: Decisions }) {
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  const { items, open, environmentId } = decisions;
  return (
    <div className="min-w-0 rounded-lg border bg-card">
      <Button
        variant="ghost"
        className="w-full justify-start"
        aria-expanded={expanded}
        aria-controls={id}
        onClick={() => setExpanded(!expanded)}
      >
        <ListChecksIcon aria-hidden className="size-4" />
        Orchestrator decisions
        <span className="rounded bg-muted px-1.5 text-xs tabular-nums">{items.length}</span>
        <ChevronDownIcon
          aria-hidden
          className={expanded ? "ms-auto size-4 rotate-180" : "ms-auto size-4"}
        />
      </Button>
      <div id={id} hidden={!expanded} className="min-w-0 border-t">
        {expanded &&
          items.map((item) => (
            <SourcedOpenItemCard
              key={item.id}
              item={item}
              environmentId={environmentId}
              detail={open.details[item.id]}
              onOpen={open.open}
              act={open.act}
            />
          ))}
      </div>
    </div>
  );
}
