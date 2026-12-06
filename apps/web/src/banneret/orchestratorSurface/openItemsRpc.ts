// Banneret Hub: open items over the machine's own RPC. Failures keep the server's `code` so the card can tell a
// changed item (`stale`) from any other trouble.
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { BANNERET_OPEN_ITEM_WS_METHODS, type EnvironmentId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";

import { connectionAtomRuntime } from "../../connection/runtime";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import type { OpenItemsClient } from "./openItems";

const list = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:open-items",
  tag: BANNERET_OPEN_ITEM_WS_METHODS.list,
});
const act = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:open-item-act",
  tag: BANNERET_OPEN_ITEM_WS_METHODS.act,
});

const MAX_PAGES = 50;

export const rpcOpenItemsClient: OpenItemsClient = {
  // Every page, so a pending decision never falls off a first page of 100.
  list: async (environmentId, workspaceId, show) => {
    const items = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      const result = await runAtomCommand(appAtomRegistry, list, {
        environmentId: environmentId as EnvironmentId,
        input: { workspaceId, show, limit: 100, ...(cursor ? { cursor } : {}) },
      });
      if (result._tag !== "Success") throw Cause.squash(result.cause);
      items.push(...result.value.items);
      if (result.value.nextCursor === null) break;
      cursor = result.value.nextCursor;
    }
    return items;
  },
  act: async ({ environmentId, ...input }) => {
    const result = await runAtomCommand(appAtomRegistry, act, {
      environmentId: environmentId as EnvironmentId,
      input,
    });
    if (result._tag === "Success") return result.value;
    throw Cause.squash(result.cause);
  },
};
