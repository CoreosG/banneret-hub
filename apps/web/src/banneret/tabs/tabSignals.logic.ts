// Banneret Hub: the one mark a tab carries, strongest first: waiting on you, unread, agent working.
// It is read from each thread's current state, so answering or opening the thread clears it, and by
// the rule the thread notifications use (resolveThreadListStatus). Only agents count: a guest message
// is a person's, and a failed or usage-limited run asks nothing.
import {
  effectiveSnoozed,
  type ThreadSnoozeShell,
} from "@t3tools/client-runtime/state/thread-settled";
import {
  hasUnseenCompletion,
  resolveThreadListRowStatus,
  type ThreadListRowStatusInput,
} from "@t3tools/client-runtime/state/thread-status";
import {
  banneretNeedVisible,
  type BanneretFeedNeedsItem,
  type BanneretFeature,
} from "@t3tools/contracts";

import { needInWorkspace } from "../relayFeed.logic";

export type TabMarkKind = "needs" | "unread" | "working";

export function threadMark(
  thread: ThreadListRowStatusInput & ThreadSnoozeShell & { readonly archivedAt: string | null },
  now: string,
): TabMarkKind | null {
  if (thread.archivedAt !== null || effectiveSnoozed(thread, { now })) return null;
  const agentOnly = { ...thread, pendingGuestMessageCount: 0 };
  switch (resolveThreadListRowStatus(agentOnly)) {
    case "approval":
    case "input":
      return "needs";
    case "preparing":
    case "working":
      return "working";
    case "ready":
      return hasUnseenCompletion(agentOnly) ? "unread" : null;
    default:
      return null;
  }
}

/** The tab you are in shows only what waits on you. */
export const shownMark = (mark: TabMarkKind | null, active: boolean) =>
  active && mark !== "needs" ? null : mark;

export interface TabSignals {
  /** How many threads and agent questions wait on you. */
  readonly needs: number;
  /** The strongest mark among them. */
  readonly mark: TabMarkKind | null;
}

export const NO_SIGNALS: TabSignals = { needs: 0, mark: null };

export interface SignalEntry {
  readonly tab: string;
  /** The waiting thread, or the relay item that names none; it counts once however often listed. */
  readonly source: string;
  readonly mark: TabMarkKind;
}

const STRENGTH: Readonly<Record<TabMarkKind, number>> = { needs: 3, unread: 2, working: 1 };

export function collectTabSignals(
  entries: ReadonlyArray<SignalEntry>,
): ReadonlyMap<string, TabSignals> {
  const waiting = new Map<string, Set<string>>();
  const marks = new Map<string, TabMarkKind>();
  for (const { tab, source, mark } of entries) {
    const strongest = marks.get(tab);
    if (strongest === undefined || STRENGTH[mark] > STRENGTH[strongest]) marks.set(tab, mark);
    if (mark !== "needs") continue;
    const sources = waiting.get(tab);
    if (sources) sources.add(source);
    else waiting.set(tab, new Set([source]));
  }
  return new Map(
    [...marks].map(([tab, mark]) => [tab, { mark, needs: waiting.get(tab)?.size ?? 0 }]),
  );
}

// What an agent asks of you through a company relay. Mentions, reviews, hand-offs and approval
// requests come from people.
const AGENT_NEED_KINDS: ReadonlySet<string> = new Set([
  "thread_question",
  "thread_approval",
  "agent_question",
  "chat_ask",
]);

export function relayNeedEntries(input: {
  readonly tab: string;
  readonly items: ReadonlyArray<BanneretFeedNeedsItem>;
  /** The machine the relay was read through. */
  readonly environmentId: string;
  /** Whether a thread on that machine belongs to this tab's workspace. */
  readonly threadIsHere: (threadId: string) => boolean;
  readonly featureOn: (feature: BanneretFeature) => boolean;
  readonly threadSource: (threadId: string) => string;
}): SignalEntry[] {
  return input.items
    .filter(
      (item) =>
        AGENT_NEED_KINDS.has(item.kind) &&
        banneretNeedVisible(item, input.featureOn) &&
        needInWorkspace(item, input.environmentId, input.threadIsHere),
    )
    .map((item) => ({
      tab: input.tab,
      source: item.deepLink?.threadId
        ? input.threadSource(item.deepLink.threadId)
        : `relay:${item.id}`,
      mark: "needs" as const,
    }));
}

export interface OffscreenTab {
  /** Its place in the bar. */
  readonly index: number;
  readonly side: "left" | "right";
  readonly mark: TabMarkKind | null;
  readonly needs: number;
}

/** What the overflow button says about the tabs out of view, and the one it scrolls to. */
export function summarizeOverflow(offscreen: ReadonlyArray<OffscreenTab>) {
  const needs = offscreen.reduce((sum, tab) => sum + (tab.mark === "needs" ? tab.needs : 0), 0);
  const mark = (["needs", "unread", "working"] as const).find((kind) =>
    offscreen.some((tab) => tab.mark === kind),
  );
  const carrying = mark === undefined ? offscreen : offscreen.filter((tab) => tab.mark === mark);
  // The next one to the right, else the nearest to the left.
  const target =
    carrying.find((tab) => tab.side === "right") ?? carrying.findLast((tab) => tab.side === "left");
  return { needs, mark: mark ?? null, target: target ?? null };
}

/** What a tab's accessible name adds for its mark. A single chat has no count. */
export function markWords(mark: TabMarkKind | null, count?: number): string {
  if (mark === "needs") {
    if (count === undefined) return ", waiting on you";
    return count === 1 ? ", 1 needs you" : `, ${count} need you`;
  }
  if (mark === "unread") return ", unread";
  return mark === "working" ? ", agent working" : "";
}
