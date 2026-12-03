import type { BanneretMapEntry } from "@t3tools/contracts";
import { AlertCircleIcon, CheckCircle2Icon, ChevronDownIcon, CircleDashedIcon } from "lucide-react";
import { useId } from "react";

import { Button } from "../components/ui/button";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxTrigger,
} from "../components/ui/combobox";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../components/ui/tooltip";

function planHealth(plan: BanneretMapEntry) {
  if (plan.map === null || plan.map.state === "not_measured") return "Broken";
  if (plan.map.state === "partial" || plan.map.notMeasured.length > 0) return "Partial";
  return "OK";
}

const HEALTH_ICONS = {
  Broken: AlertCircleIcon,
  Partial: CircleDashedIcon,
  OK: CheckCircle2Icon,
};

function PlanHealth({ health }: { readonly health: ReturnType<typeof planHealth> }) {
  const Icon = HEALTH_ICONS[health];
  return (
    <Icon
      role="img"
      aria-label={health}
      className={`size-3.5 shrink-0 ${health === "Broken" ? "text-destructive" : "text-muted-foreground"}`}
    />
  );
}

export function BuildPlanPicker(props: {
  readonly plans: ReadonlyArray<BanneretMapEntry>;
  readonly selected: BanneretMapEntry;
  readonly onPick: (id: string) => void;
}) {
  const health = planHealth(props.selected);
  const descriptionId = useId();
  return (
    <Combobox
      items={props.plans}
      itemToStringLabel={(plan) => plan.title}
      isItemEqualToValue={(a, b) => a.id === b.id}
      autoHighlight
      value={props.selected}
      onValueChange={(plan) => {
        if (plan && plan.id !== props.selected.id) props.onPick(plan.id);
      }}
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <ComboboxTrigger
              aria-label={`Build plan: ${props.selected.title}`}
              aria-describedby={descriptionId}
              render={<Button variant="outline" size="sm" />}
              className="min-w-14 max-w-56 shrink"
            />
          }
        >
          <PlanHealth health={health} />
          <span id={descriptionId} hidden>
            {health}
          </span>
          <span className="min-w-0 truncate">{props.selected.title}</span>
          <ChevronDownIcon aria-hidden className="size-3.5 shrink-0 opacity-70" />
        </TooltipTrigger>
        <TooltipPopup className="max-w-80 wrap-anywhere">
          {props.selected.title} · {health}
        </TooltipPopup>
      </Tooltip>
      <ComboboxPopup>
        <ComboboxSearchInput aria-label="Search plans" placeholder="Search plans" />
        <ComboboxEmpty>No plans match.</ComboboxEmpty>
        <ComboboxList>
          {(plan: BanneretMapEntry) => (
            <ComboboxItem key={plan.id} value={plan}>
              <PlanHealth health={planHealth(plan)} />
              <span className="min-w-0 truncate">{plan.title}</span>
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxPopup>
    </Combobox>
  );
}
