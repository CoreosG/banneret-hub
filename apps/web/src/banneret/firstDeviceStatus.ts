import { useAtomValue } from "@effect/atom-react";
import { createEnvironmentRpcSubscriptionAtomFamily } from "@t3tools/client-runtime/state/runtime";
import { FIRST_DEVICE_CHANGES_WS_METHOD, type EnvironmentId } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { connectionAtomRuntime } from "../connection/runtime";

export const FIRST_DEVICE_COMMAND = "banneret device confirm-first";

const changes = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "First paired device",
  tag: FIRST_DEVICE_CHANGES_WS_METHOD,
  idleTtlMs: 0,
});

const noMachine = Atom.make(AsyncResult.initial<never, never>());

export function useFirstDeviceStatus(environmentId: EnvironmentId | null) {
  const snapshot = useAtomValue(
    environmentId === null ? noMachine : changes({ environmentId, input: {} }),
  );
  return AsyncResult.isSuccess(snapshot) ? snapshot.value : null;
}

const unconfirmed = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => {
    const status = get(changes({ environmentId, input: {} }));
    return AsyncResult.isSuccess(status) && status.value.unconfirmed === true;
  }),
);

/** Keep listening to earlier candidates so a later change can take priority. */
export function firstUnconfirmedMachine(
  candidates: readonly EnvironmentId[],
  pending: (id: EnvironmentId) => Atom.Atom<boolean>,
) {
  return Atom.make((get) => candidates.find((id) => get(pending(id))) ?? null);
}

const firstPending = Atom.family((key: string) =>
  firstUnconfirmedMachine(JSON.parse(key) as EnvironmentId[], unconfirmed),
);

export function useUnconfirmedMachine(candidates: readonly EnvironmentId[]) {
  return useAtomValue(firstPending(JSON.stringify(candidates)));
}
