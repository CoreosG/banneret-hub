import type { BanneretMapEntry } from "@t3tools/contracts";
import { AlertCircleIcon, CheckCircle2Icon, ChevronDownIcon, CircleDashedIcon } from "lucide-react";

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

function PlanHealth({ plan }: { readonly plan: BanneretMapEntry }) {
  if (plan.map === null || plan.map.state === "not_measured") {
    return (
      <AlertCircleIcon
        role="img"
        aria-label="Broken"
        className="size-3.5 shrink-0 text-destructive"
      />
    );
  }
  if (plan.map.state === "partial" || plan.map.notMeasured.length > 0) {
    return (
      <CircleDashedIcon
        role="img"
        aria-label="Partial"
        className="size-3.5 shrink-0 text-muted-foreground"
      />
    );
  }
  return (
    <CheckCircle2Icon
      role="img"
      aria-label="OK"
      className="size-3.5 shrink-0 text-muted-foreground"
    />
  );
}

export function BuildPlanPicker(props: {
  readonly plans: ReadonlyArray<BanneretMapEntry>;
  readonly selected: BanneretMapEntry;
  readonly onPick: (id: string) => void;
}) {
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
      <ComboboxTrigger
        aria-label={`Build plan: ${props.selected.title}`}
        render={<Button variant="outline" size="sm" />}
        className="min-w-0 max-w-28 lg:max-w-56"
      >
        <PlanHealth plan={props.selected} />
        <span className="min-w-0 truncate">{props.selected.title}</span>
        <ChevronDownIcon aria-hidden className="size-3.5 shrink-0 opacity-70" />
      </ComboboxTrigger>
      <ComboboxPopup>
        <ComboboxSearchInput aria-label="Search plans" placeholder="Search plans" />
        <ComboboxEmpty>No plans match.</ComboboxEmpty>
        <ComboboxList>
          {(plan: BanneretMapEntry) => (
            <ComboboxItem key={plan.id} value={plan}>
              <PlanHealth plan={plan} />
              <span className="min-w-0 truncate">{plan.title}</span>
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxPopup>
    </Combobox>
  );
}
