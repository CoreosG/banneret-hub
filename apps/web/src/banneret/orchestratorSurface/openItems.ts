// Banneret Hub: the web side of open items (banneret_OpenItems contract). A list reads summaries; opening an
// item reads it in full and clears its Updated marker; a decision names the revision the person saw, and a
// changed item refuses it. One store per workspace is shared by the panel and the thread's cards, so an answer
// in one shows in the other at once. `OpenItemsClient` is the one seam; tests replace the transport.
import type { OpenItem, OpenItemAction, OpenItemSummary } from "@t3tools/contracts";
import { useEffect } from "react";
import { create } from "zustand";

import { rpcOpenItemsClient } from "./openItemsRpc";

export type { OpenItem, OpenItemAction, OpenItemSummary };

export interface OpenItemsClient {
  /** Every page of the items with that status, newest first. */
  readonly list: (
    environmentId: string,
    workspaceId: string,
    show: "open" | "closed",
  ) => Promise<ReadonlyArray<OpenItemSummary>>;
  readonly act: (input: {
    readonly environmentId: string;
    readonly workspaceId: string;
    readonly id: string;
    readonly action: OpenItemAction;
    readonly revision: number;
    readonly option?: string;
    readonly text?: string;
  }) => Promise<OpenItem>;
}

let installed: OpenItemsClient | null = null;
/** Replaces the transport (tests); `null` returns to the machine's own. */
export function setOpenItemsClient(client: OpenItemsClient | null) {
  installed = client;
}
const client = () => installed ?? rpcOpenItemsClient;

export const isClosed = (item: Pick<OpenItemSummary, "status">) =>
  item.status === "answered" || item.status === "approved" || item.status === "dismissed";

/** Newest change first. */
export const byNewestChange = (a: OpenItemSummary, b: OpenItemSummary) =>
  Date.parse(b.updatedAt) - Date.parse(a.updatedAt);

const POLL_MS = 20_000;
const STALE_MESSAGE = "It was updated. Review it again.";
const codeOf = (error: unknown) => (error as { code?: string } | null)?.code;

interface Slot {
  readonly openState: "loading" | "ready" | "error";
  readonly open: ReadonlyArray<OpenItemSummary>;
  readonly closed: ReadonlyArray<OpenItemSummary>;
  readonly closedState: "idle" | "loading" | "ready" | "error";
  readonly details: Readonly<Record<string, OpenItem>>;
}
const EMPTY: Slot = {
  openState: "loading",
  open: [],
  closed: [],
  closedState: "idle",
  details: {},
};
const useSlots = create<{ slots: Readonly<Record<string, Slot>> }>(() => ({ slots: {} }));
const keyOf = (environmentId: string, workspaceId: string) =>
  `${environmentId}\u0000${workspaceId}`;
const change = (key: string, fn: (slot: Slot) => Slot) =>
  useSlots.setState(({ slots }) => ({ slots: { ...slots, [key]: fn(slots[key] ?? EMPTY) } }));
/** Forgets everything read (tests). */
export const forgetOpenItems = () => useSlots.setState({ slots: {} });

/** The item as the server now has it, in whichever list its status puts it. */
function place(slot: Slot, next: OpenItem): Slot {
  const without = (list: ReadonlyArray<OpenItemSummary>) =>
    list.filter((item) => item.id !== next.id);
  return {
    ...slot,
    details: { ...slot.details, [next.id]: next },
    open: isClosed(next) ? without(slot.open) : [next, ...without(slot.open)],
    closed: isClosed(next) ? [next, ...without(slot.closed)] : without(slot.closed),
  };
}

// A decision can finish while a list is in flight. Keep the affected rows from the
// newer response and still take unrelated changes from the list.
function reconcile(
  slot: Slot,
  before: Slot,
  show: "open" | "closed",
  rows: readonly OpenItemSummary[],
): Slot {
  const other = show === "open" ? "closed" : "open";
  const incoming = new Map(rows.map((row) => [row.id, row]));
  // Closing does not change the revision. History learned during this request
  // can therefore supersede an open summary even at the same revision.
  const priorClosed =
    show === "open" && before.closed !== slot.closed ? new Set(before.closed) : null;
  for (const row of slot[other]) {
    const candidate = incoming.get(row.id);
    if (
      candidate &&
      (candidate.revision < row.revision ||
        (candidate.revision === row.revision && priorClosed && !priorClosed.has(row)))
    ) {
      incoming.delete(row.id);
    }
  }
  const details = { ...slot.details };
  for (const [id, detail] of Object.entries(slot.details)) {
    const row = incoming.get(id);
    if (detail !== before.details[id] && (!row || row.revision <= detail.revision)) {
      if (isClosed(detail) === (show === "closed")) incoming.set(id, detail);
      else incoming.delete(id);
    } else if (row && isClosed(row) !== isClosed(detail)) {
      // A different window moved this item. Its old briefing has the wrong resolution.
      delete details[id];
    }
  }
  return {
    ...slot,
    details,
    [show]: [...incoming.values()],
    [other]: slot[other].filter((row) => !incoming.has(row.id)),
    [show === "open" ? "openState" : "closedState"]: "ready",
  };
}

async function refresh(
  environmentId: string,
  workspaceId: string,
  show: "open" | "closed" = "open",
) {
  const key = keyOf(environmentId, workspaceId);
  const before = useSlots.getState().slots[key] ?? EMPTY;
  if (show === "closed") {
    if (before.closedState === "loading") return;
    change(key, (slot) => ({ ...slot, closedState: "loading" }));
  }
  try {
    const rows = await client().list(environmentId, workspaceId, show);
    change(key, (slot) => reconcile(slot, before, show, rows));
  } catch {
    change(key, (slot) =>
      show === "open" ? { ...slot, openState: "error" } : { ...slot, closedState: "error" },
    );
  }
}

// One poller per workspace, however many views show it.
const pollers = new Map<string, { count: number; timer: ReturnType<typeof setInterval> }>();
function watch(environmentId: string, workspaceId: string) {
  const key = keyOf(environmentId, workspaceId);
  const existing = pollers.get(key);
  if (existing) existing.count += 1;
  else {
    void refresh(environmentId, workspaceId);
    pollers.set(key, {
      count: 1,
      timer: setInterval(() => void refresh(environmentId, workspaceId), POLL_MS),
    });
  }
  return () => {
    const entry = pollers.get(key);
    if (!entry) return;
    entry.count -= 1;
    if (entry.count > 0) return;
    clearInterval(entry.timer);
    pollers.delete(key);
  };
}

const send = (
  environmentId: string,
  workspaceId: string,
  id: string,
  action: OpenItemAction,
  revision: number,
  extra?: { option?: string; text?: string },
) => client().act({ environmentId, workspaceId, id, action, revision, ...extra });

export function useOpenItems(environmentId: string, workspaceId: string, enabled = true) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the machine's open items while a view shows them
  useEffect(
    () => (enabled ? watch(environmentId, workspaceId) : undefined),
    [enabled, environmentId, workspaceId],
  );
  const key = keyOf(environmentId, workspaceId);
  const slot = useSlots((state) => (enabled ? (state.slots[key] ?? EMPTY) : EMPTY));
  const take = (next: OpenItem) => change(key, (current) => place(current, next));
  /** Reads the item in full, which also marks it read. */
  const open = async (item: OpenItemSummary) => {
    const next = await send(environmentId, workspaceId, item.id, "open", item.revision);
    change(key, (current) => {
      // A decision made in the other view can land before this detail request.
      const opposite = isClosed(next) ? current.open : current.closed;
      const moved = opposite.find((row) => row.id === next.id);
      if (
        moved &&
        (moved.revision > next.revision ||
          (moved.revision === next.revision && isClosed(item) === isClosed(next)))
      )
        return current;
      return place(current, next);
    });
  };
  /** The person's decision on the revision they saw. A changed item reloads and says so. */
  const act = async (
    item: OpenItemSummary,
    action: OpenItemAction,
    extra?: { option?: string; text?: string },
  ) => {
    const revision = slot.details[item.id]?.revision ?? item.revision;
    try {
      take(await send(environmentId, workspaceId, item.id, action, revision, extra));
    } catch (error) {
      if (codeOf(error) !== "stale") throw error;
      await open(item).catch(() => undefined);
      throw new Error(STALE_MESSAGE, { cause: error });
    }
  };
  return {
    items: slot.open,
    openState: slot.openState,
    closed: slot.closed,
    closedState: slot.closedState,
    details: slot.details,
    open,
    act,
    loadClosed: () => refresh(environmentId, workspaceId, "closed"),
  };
}
