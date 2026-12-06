// Banneret Hub: the web side of open items (banneretOpenItems.ts). A list reads summaries; opening an item
// reads it in full and clears its Updated marker; a decision names the revision the person saw, and a changed
// item refuses it. `OpenItemsClient` is the one seam, so the surface and its tests do not depend on the transport.
import type { OpenItem, OpenItemAction, OpenItemSummary } from "@t3tools/contracts";
import { useEffect, useState } from "react";

import { rpcOpenItemsClient } from "./openItemsRpc";

export type { OpenItem, OpenItemAction, OpenItemSummary };

export interface OpenItemsClient {
  readonly list: (
    environmentId: string,
    workspaceId: string,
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
export const STALE_MESSAGE = "It was updated. Review it again.";
const codeOf = (error: unknown) => (error as { code?: string } | null)?.code;

export function useOpenItems(environmentId: string, workspaceId: string) {
  const [items, setItems] = useState<ReadonlyArray<OpenItemSummary>>([]);
  const [details, setDetails] = useState<Readonly<Record<string, OpenItem>>>({});
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the machine's open items while the surface is open
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const next = await client().list(environmentId, workspaceId);
        if (alive) setItems(next);
      } catch {
        // A failed read keeps what is shown; the next read retries.
      }
    };
    void load();
    const timer = setInterval(() => void load(), POLL_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [environmentId, workspaceId]);
  const take = (next: OpenItem) => {
    setDetails((all) => ({ ...all, [next.id]: next }));
    setItems((all) => all.map((item) => (item.id === next.id ? next : item)));
  };
  const send = (
    id: string,
    action: OpenItemAction,
    revision: number,
    extra?: { option?: string; text?: string },
  ) => client().act({ environmentId, workspaceId, id, action, revision, ...extra });
  /** Reads the item in full, which also marks it read. */
  const open = async (item: OpenItemSummary) => take(await send(item.id, "open", item.revision));
  /** The person's decision on the revision they saw. A changed item reloads and says so. */
  const act = async (
    item: OpenItemSummary,
    action: OpenItemAction,
    extra?: { option?: string; text?: string },
  ) => {
    const revision = details[item.id]?.revision ?? item.revision;
    try {
      take(await send(item.id, action, revision, extra));
    } catch (error) {
      if (codeOf(error) !== "stale") throw error;
      await open(item).catch(() => undefined);
      throw new Error(STALE_MESSAGE, { cause: error });
    }
  };
  return { items, details, open, act };
}
