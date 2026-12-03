import { createContext, useContext, type ReactNode } from "react";
import {
  timelineEntryRunId,
  type MessagesTimelineRow,
} from "~/components/chat/MessagesTimeline.logic";
import type { TimelineEntry } from "~/session-logic";

export type TimelineCard = { readonly content: ReactNode; readonly turn: string };

export const TimelineCardsContext = createContext<readonly TimelineCard[] | undefined>(undefined);
export const useTimelineCards = () => useContext(TimelineCardsContext);

export function placeTimelineCards(
  cards: readonly TimelineCard[] | undefined,
  entries: readonly TimelineEntry[],
  rows: readonly MessagesTimelineRow[],
) {
  if (!cards?.length) return undefined;
  const entryTurns = new Map(entries.map((entry) => [entry.id, timelineEntryRunId(entry)]));
  const lastRow = new Map<string, string>();
  for (const row of rows) {
    const turn =
      row.kind === "message" || row.kind === "assistant-meta"
        ? row.message.runId
        : row.kind === "event"
          ? row.projectedItem.item.runId
          : row.kind === "work-toggle" || row.kind === "turn-fold" || row.kind === "attempt-fold"
            ? row.runId
            : entryTurns.get(row.id);
    if (turn) lastRow.set(turn, row.id);
  }
  const after = new Map<string, ReactNode[]>();
  for (const card of cards) {
    const anchor = lastRow.get(card.turn);
    if (!anchor) continue;
    const group = after.get(anchor);
    if (group) group.push(card.content);
    else after.set(anchor, [card.content]);
  }
  return after;
}
