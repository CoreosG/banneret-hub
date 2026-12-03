import { countLabel } from "./countLabel";

export function memoryCountsLabel({
  total,
  proposed,
  disputed,
}: {
  total: number;
  proposed: number;
  disputed: number;
}) {
  const confirmed = total - proposed - disputed;
  return [
    confirmed > 0 && countLabel(confirmed, "confirmed note"),
    proposed > 0 && `${proposed} proposed`,
    disputed > 0 && `${disputed} disputed`,
  ]
    .filter(Boolean)
    .join(" · ");
}
