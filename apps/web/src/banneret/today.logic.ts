// Banneret Hub: what Today shows for each block. Pure, so the page only draws.
import type { BanneretBoards, BanneretFeedToday } from "@t3tools/contracts";

import { needsCountLabel, offersSection, withHeldCalls } from "./relayFeed.logic";
import type { EnvironmentFeed } from "./relayFeedStore";
import { humanizeWord } from "./ui/status";
import type { Tone } from "./ui/tokens";

/**
 * A block's look: its rows, a line saying it is not measured (and why), or a quiet empty line.
 * A block with no rows but a not-measured source is never shown as empty.
 */
export type BlockView = "rows" | "not_measured" | "empty";

export function blockView(block: {
  readonly items: ReadonlyArray<unknown>;
  readonly notMeasured: ReadonlyArray<unknown>;
  readonly state?: string;
}): BlockView {
  if (block.items.length > 0) return "rows";
  return block.state === "not_measured" || block.notMeasured.length > 0 ? "not_measured" : "empty";
}

export interface TodayCounts {
  /** The same figure as the sidebar badge: "4", "4+" or "99+". */
  readonly needs: string | null;
  readonly stuck: number | null;
  readonly shipped: number | null;
  /** "since your last visit" applies only when the device has a cutoff. */
  readonly sinceVisit: boolean;
}

type NeedsSource = Pick<
  EnvironmentFeed,
  | "needsCount"
  | "needs"
  | "needsNextCursor"
  | "today"
  | "sections"
  | "sectionsKnown"
  | "disabledSections"
>;

/**
 * The Needs you figure, matching the sidebar: the relay's count, else the loaded Needs you list,
 * else Today's own block; "+" when more pages wait.
 */
export function needsFigure(feed: NeedsSource | null, held: number): string | null {
  if (feed?.disabledSections?.includes("needs")) return null;
  if (feed === null || !offersSection(feed, "needs")) return withHeldCalls(null, held);
  const block = feed.today?.needsYou;
  const loaded = feed.needs?.length ?? block?.items.length ?? null;
  return withHeldCalls(
    needsCountLabel({
      needsCount: feed.needsCount,
      loaded,
      more: feed.needs === null ? block?.nextCursor != null : feed.needsNextCursor !== null,
    }),
    held,
  );
}

/** The header's counts. */
export function todayCounts(
  today: BanneretFeedToday | null,
  needs: string | null,
  sinceVisit: boolean,
): TodayCounts {
  return {
    needs: needs === "0" ? null : needs,
    stuck: today?.stuck.items.length || null,
    shipped: today?.shipped.items.length || null,
    sinceVisit,
  };
}

/** "1 failing · 2 warnings" over the health tiles, or null when nothing is off. */
export function healthSummary(items: ReadonlyArray<{ readonly state: string }>): string | null {
  const failing = items.filter((item) => item.state === "bad").length;
  const warning = items.filter((item) => item.state === "warning").length;
  const parts = [
    failing === 0 ? null : `${failing} failing`,
    warning === 0 ? null : `${warning} ${warning === 1 ? "warning" : "warnings"}`,
  ].filter((part) => part !== null);
  return parts.length === 0 ? null : parts.join(" · ");
}

const WORKING_TONES: Readonly<Record<string, Tone>> = {
  working: "ok",
  waiting: "warn",
};

/** The dot beside a person at work: green working, amber waiting, else neutral. */
export const workingTone = (state: string | undefined): Tone =>
  (state === undefined ? undefined : WORKING_TONES[state]) ?? "muted";

/** The first letter of a login for its avatar; "?" for an empty one. */
export function initial(login: string): string {
  const first = login.trim().charAt(0);
  return first === "" ? "?" : first.toUpperCase();
}

export function workingNow<T extends { readonly state?: string | undefined }>(
  items: ReadonlyArray<T>,
): ReadonlyArray<T> {
  return items.filter(({ state }) => state === "working" || state === "waiting");
}

/**
 * A Working now row's title: the task's title; else the thread's own title when this app holds that
 * thread; else the machine's name. Never the branch.
 */
export function workingTitle(input: {
  readonly taskTitle: string | undefined;
  readonly threadTitle: string | undefined;
  readonly machineLabel: string | undefined;
}): { readonly kind: "task" | "thread" | "session"; readonly text: string } {
  const task = input.taskTitle?.trim();
  if (task) return { kind: "task", text: task };
  const thread = input.threadTitle?.trim();
  if (thread) return { kind: "thread", text: thread };
  return { kind: "session", text: `Agent session on ${input.machineLabel ?? "another machine"}` };
}

/**
 * A health source's name for people: the relay's plain words, else the source id spoken aloud.
 * A label that only repeats an id counts as none.
 */
export function sourceName(label: string | undefined, source: string, itemId?: string): string {
  const name = label?.trim();
  const sourceId = source.trim();
  return name && name !== sourceId && name !== itemId
    ? name
    : humanizeWord(sourceId || itemId || "");
}

export interface StuckSplit<T> {
  readonly recent: ReadonlyArray<T>;
  readonly older: ReadonlyArray<T>;
}

/**
 * Splits Stuck at the relay's cutoff. Without a cutoff nothing is old; an item whose time cannot be
 * read stays in view.
 */
export function splitStuck<T extends { readonly since: string }>(
  items: ReadonlyArray<T>,
  foldAfterSeconds: number | undefined,
  nowMs: number,
): StuckSplit<T> {
  if (foldAfterSeconds === undefined) return { recent: items, older: [] };
  const isOlder = (item: T) => nowMs - Date.parse(item.since) > foldAfterSeconds * 1000;
  return { recent: items.filter((item) => !isOlder(item)), older: items.filter(isOlder) };
}

/** The boards Stuck can filter by: offered only when the company has more than one. */
export function stuckBoards(
  boards: BanneretBoards | null | undefined,
): ReadonlyArray<{ readonly id: string; readonly title: string }> {
  const list = boards?.boards ?? [];
  return list.length > 1 ? list.map(({ id, title }) => ({ id, title })) : [];
}

/**
 * The stuck items whose task is on a board. An item with no task belongs to no board, so it shows
 * only under "All boards".
 */
export function stuckOnBoard<
  T extends { readonly task?: { readonly id?: string | undefined } | undefined },
>(
  items: ReadonlyArray<T>,
  boards: BanneretBoards | null | undefined,
  boardId: string,
): ReadonlyArray<T> {
  const ids = new Set(
    boards?.boards.find((entry) => entry.id === boardId)?.board?.cards.map((card) => card.task.id),
  );
  return items.filter((item) => item.task?.id !== undefined && ids.has(item.task.id));
}
