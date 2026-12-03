import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  approvalRequestFeatures,
  BANNERET_RELAY_FEED_WS_METHODS,
  type ApprovalRequestAction,
  type ApprovalRequestResult,
} from "@t3tools/contracts";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import type { RelayTarget } from "./enrolmentStore";
import { readRelayFeature } from "./featuresStore";

export const approvalRequestCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:approval-requests",
  tag: BANNERET_RELAY_FEED_WS_METHODS.approvalRequests,
});

export const approvalRequestRpc = {
  async run(
    { environmentId, relayOrigin }: RelayTarget,
    action: ApprovalRequestAction,
  ): Promise<ApprovalRequestResult> {
    if (
      !approvalRequestFeatures.every((feature) =>
        readRelayFeature(environmentId, relayOrigin, feature),
      )
    )
      return { kind: "off" };
    try {
      const result = await runAtomCommand(appAtomRegistry, approvalRequestCommand, {
        environmentId,
        input: { relayOrigin, action },
      });
      if (result._tag === "Success") return result.value;
    } catch {
      return { kind: "unavailable" };
    }
    return { kind: "unavailable" };
  },
};
