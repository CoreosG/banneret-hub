// Banneret Hub: what Today shows for each block. Pure, so the page only draws.
import type { BanneretBoards, BanneretFeedToday } from "@t3tools/contracts";

import { needsCountLabel } from "./relayFeed.logic";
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
}): BlockView {
  if (block.items.length > 0) return "rows";
  return block.notMeasured.length > 0 ? "not_measured" : "empty";
}

export interface TodayCounts {
  /** The same figure as the sidebar badge: "4", "4+" or "99+". */
  readonly needs: string;
  readonly stuck: number;
  readonly shipped: number;
  /** "since your last visit" applies only when the device has a cutoff. */
  readonly sinceVisit: boolean;
}

/** What the Needs you count is read from: the relay's own count, else the loaded list. */
export interface NeedsSource {
  readonly needsCount: number | null;
  readonly needs: ReadonlyArray<unknown> | null;
  readonly needsNextCursor: string | null;
}

/**
 * The Needs you figure, matching the sidebar: the relay's count, else the loaded Needs you list,
 * else Today's own block; "+" when more pages wait.
 */
export function needsFigure(feed: NeedsSource, today: BanneretFeedToday | null): string {
  const fromList = feed.needs !== null;
  return (
    needsCountLabel({
      needsCount: feed.needsCount,
      loaded: fromList ? feed.needs!.length : (today?.needsYou.items.length ?? null),
      more: fromList ? feed.needsNextCursor !== null : today?.needsYou.nextCursor != null,
    }) ?? "0"
  );
}

/** The header's counts. */
export function todayCounts(
  today: BanneretFeedToday,
  feed: NeedsSource,
  sinceVisit: boolean,
): TodayCounts {
  return {
    needs: needsFigure(feed, today),
    stuck: today.stuck.items.length,
    shipped: today.shipped.items.length,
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

const AT_WORK = new Set(["working", "waiting"]);

/**
 * Working now lists agents that are working or waiting. A relay that leaves a state out (idle,
 * stopped, not heard from) is never shown it. The relay sends a row for every held claim and sets a
 * state only when the claim has sessions, so a row with no state is kept only when it has sessions;
 * with none it is a claim without a running agent and is dropped.
 */
export function workingNow<
  T extends { readonly state?: string | undefined; readonly sessions?: number | undefined },
>(items: ReadonlyArray<T>): ReadonlyArray<T> {
  return items.filter((item) =>
    item.state === undefined ? (item.sessions ?? 0) > 0 : AT_WORK.has(item.state),
  );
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
 * A health source's name for people: the relay's plain words when it has some, else the id spoken
 * aloud. A label that only repeats an id counts as none.
 */
export function sourceName(label: string | undefined, ...ids: ReadonlyArray<string>): string {
  const name = label?.trim();
  return name && !ids.includes(name) ? name : humanizeWord(ids[0] ?? "");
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
