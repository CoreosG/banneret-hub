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

export const rpcOpenItemsClient: OpenItemsClient = {
  list: async (environmentId, workspaceId) => {
    const result = await runAtomCommand(appAtomRegistry, list, {
      environmentId: environmentId as EnvironmentId,
      input: { workspaceId, show: "all", limit: 100 },
    });
    if (result._tag === "Success") return result.value.items;
    throw Cause.squash(result.cause);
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
