import { countLabel } from "./countLabel";

export function memoryNoteCountLabel(count: number, status: string) {
  return status === "confirmed" ? countLabel(count, "confirmed note") : `${count} ${status}`;
}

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
    memoryNoteCountLabel(confirmed, "confirmed"),
    memoryNoteCountLabel(proposed, "proposed"),
    disputed > 0 && memoryNoteCountLabel(disputed, "disputed"),
  ]
    .filter(Boolean)
    .join(" · ");
}
