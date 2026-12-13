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

async function refresh(environmentId: string, workspaceId: string) {
  try {
    const open = await client().list(environmentId, workspaceId, "open");
    change(keyOf(environmentId, workspaceId), (slot) => ({ ...slot, open, openState: "ready" }));
  } catch {
    change(keyOf(environmentId, workspaceId), (slot) => ({ ...slot, openState: "error" }));
  }
}
async function loadClosed(environmentId: string, workspaceId: string) {
  const key = keyOf(environmentId, workspaceId);
  if (useSlots.getState().slots[key]?.closedState === "loading") return;
  change(key, (slot) => ({ ...slot, closedState: "loading" }));
  try {
    const closed = await client().list(environmentId, workspaceId, "closed");
    change(key, (slot) => ({ ...slot, closed, closedState: "ready" }));
  } catch {
    change(key, (slot) => ({ ...slot, closedState: "error" }));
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

export function useOpenItems(environmentId: string, workspaceId: string) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the machine's open items while a view shows them
  useEffect(() => watch(environmentId, workspaceId), [environmentId, workspaceId]);
  const key = keyOf(environmentId, workspaceId);
  const slot = useSlots((state) => state.slots[key] ?? EMPTY);
  const take = (next: OpenItem) => change(key, (current) => place(current, next));
  /** Reads the item in full, which also marks it read. */
  const open = async (item: OpenItemSummary) =>
    take(await send(environmentId, workspaceId, item.id, "open", item.revision));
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
    loadClosed: () => loadClosed(environmentId, workspaceId),
  };
}
