import type { ReactNode } from "react";

import type { UpdateEverythingRow } from "~/components/sidebar/updateEverything.logic";
import { Checkbox as RowCheckbox } from "~/components/ui/checkbox";
import {
  countSelected,
  isSelectableRow,
  type SkippedMachines,
  updateButtonLabel,
  useUpdateSelection,
} from "./updateSelection";

import { UpdateHubVersion } from "./UpdateHubVersion";

export const hubVersion = (row: UpdateEverythingRow, version: string | null, app: ReactNode) => (
  <UpdateHubVersion row={row} version={version} app={app} />
);

export interface Props {
  readonly selectable?: boolean;
  readonly onConfirm: (skipped: SkippedMachines) => void;
}

export function useSelection(
  rows: readonly UpdateEverythingRow[],
  selectable = false,
  onConfirm: Props["onConfirm"],
  confirmLabel?: string,
) {
  const { skipped, toggle } = useUpdateSelection();
  const count = selectable ? countSelected(rows, skipped) : rows.length;
  return {
    count,
    skipped,
    toggle,
    selectable,
    label: selectable ? (rows.length > 0 ? updateButtonLabel(count) : undefined) : confirmLabel,
    /** The given title, else a count of the ticked machines once some are unticked. */
    title: (given: string | undefined) =>
      given ?? (selectable && count !== rows.length ? `${updateButtonLabel(count)}?` : undefined),
    confirmButton: (disabled: boolean) => ({
      disabled: disabled || (selectable && count === 0),
      onClick: () => onConfirm(skipped),
    }),
  };
}

export function Checkbox({
  row,
  selection,
}: {
  row: UpdateEverythingRow;
  selection: ReturnType<typeof useSelection>;
}) {
  const id = row.environmentId;
  if (!selection.selectable || id === null || !isSelectableRow(row)) return null;
  return (
    <RowCheckbox
      checked={!selection.skipped.has(id)}
      onCheckedChange={() => selection.toggle(id)}
      aria-label={row.label}
    />
  );
}
