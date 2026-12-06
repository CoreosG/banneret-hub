// Banneret Hub: the New thread picker's probe of this machine's links. Listing them asks every linked
// machine, so the answer stays fresh for 30 seconds and reopening the palette reuses it.
import { createEnvironmentRpcQueryAtomFamily } from "@t3tools/client-runtime/state/runtime";
import { WS_METHODS } from "@t3tools/contracts";

import { connectionAtomRuntime } from "../connection/runtime";

export const LINK_HEALTH_FRESH_MS = 30_000;

export const linkHealth = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "banneret:new-thread-picker:link-health",
  tag: WS_METHODS.peerLinksList,
  staleTimeMs: LINK_HEALTH_FRESH_MS,
});
