import { useAtomValue } from "@effect/atom-react";
import { createEnvironmentRpcSubscriptionAtomFamily } from "@t3tools/client-runtime/state/runtime";
import { FIRST_DEVICE_CHANGES_WS_METHOD, type EnvironmentId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { connectionAtomRuntime } from "../connection/runtime";

export const FIRST_DEVICE_COMMAND = "banneret device confirm-first";

const changes = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "First paired device",
  tag: FIRST_DEVICE_CHANGES_WS_METHOD,
  idleTtlMs: 0,
});

export function useFirstDeviceStatus(environmentId: EnvironmentId) {
  const snapshot = useAtomValue(changes({ environmentId, input: {} }));
  return AsyncResult.isSuccess(snapshot) ? snapshot.value : null;
}
