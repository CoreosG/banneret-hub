import { countLabel } from "./countLabel";

export function memoryNoteCountLabel(count: number, status: string) {
  return status === "confirmed" ? countLabel(count, "confirmed note") : `${count} ${status}`;
}

export function memoryCountsLabel({
  total,
  proposed,
  disputed,
  omitted,
}: {
  total: number;
  proposed: number;
  disputed: number;
  omitted?: number | undefined;
}) {
  const confirmed = total - proposed - disputed;
  return [
    memoryNoteCountLabel(confirmed, "confirmed"),
    memoryNoteCountLabel(proposed, "proposed"),
    disputed > 0 && memoryNoteCountLabel(disputed, "disputed"),
    !!omitted && `${countLabel(omitted, "note")} did not fit`,
  ]
    .filter(Boolean)
    .join(" · ");
}
