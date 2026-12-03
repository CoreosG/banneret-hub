import type { ReactNode } from "react";
import {
  timelineEntryStartsResponse,
  type MessagesTimelineRow,
} from "~/components/chat/MessagesTimeline.logic";
import type { TimelineEntry } from "~/session-logic";

export type TimelineCard = { readonly content: ReactNode } & (
  | { readonly turn: string }
  | { readonly createdAt: number }
);

/** Attach cards to the next visible turn so virtualization moves them with that row. */
export function placeTimelineCards(
  cards: readonly TimelineCard[] | undefined,
  entries: readonly TimelineEntry[],
  rows: readonly MessagesTimelineRow[],
) {
  if (!cards?.length) return undefined;
  const visible = new Set(rows.map(({ id }) => id));
  const starts = entries.filter(timelineEntryStartsResponse).map((entry) => ({
    id: entry.id,
    time: Date.parse(entry.createdAt),
    runId:
      entry.kind === "message"
        ? entry.message.runId
        : entry.kind === "work"
          ? entry.entry.runId
          : null,
  }));
  const before = new Map<string | null, ReactNode[]>();
  for (const card of cards) {
    const turn =
      "turn" in card
        ? starts.findIndex((start) => start.runId === card.turn)
        : starts.findLastIndex((start) => start.time <= card.createdAt);
    const anchor =
      turn < 0
        ? null
        : (starts.find((start, index) => index > turn && visible.has(start.id))?.id ?? null);
    const group = before.get(anchor);
    if (group) group.push(card.content);
    else before.set(anchor, [card.content]);
  }
  return before;
}
