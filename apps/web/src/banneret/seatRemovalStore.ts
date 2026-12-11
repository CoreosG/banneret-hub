// Banneret Hub: seat removals an admin says they have run. The app runs nothing, so this is only what
// they told this window; a reload forgets it and the list shows what the machines report.
import type { PoolSeat } from "@t3tools/contracts";
import { create } from "zustand";

import { finishedRemovals, removalKey, type Removal } from "./seatRemoval.logic";

type Removals = {
  readonly waiting: Readonly<Record<string, Removal>>;
  readonly removed: ReadonlyArray<Removal>;
};

export const noRemovals: Removals = { waiting: {}, removed: [] };

export const useSeatRemovals = create<Record<string, Removals>>(() => ({}));

export function startSeatRemoval(relay: string, removal: Removal) {
  useSeatRemovals.setState((state) => {
    const { waiting, removed } = state[relay] ?? noRemovals;
    return { [relay]: { removed, waiting: { ...waiting, [removalKey(removal)]: removal } } };
  });
}

/** Called with each list the relay sends: a seat no machine reports any more is removed. */
export function settleSeatRemovals(relay: string, seats: ReadonlyArray<PoolSeat> | undefined) {
  const current = useSeatRemovals.getState()[relay];
  if (!current || !seats) return;
  const finished = finishedRemovals(seats, current.waiting);
  if (!finished.length) return;
  const waiting = { ...current.waiting };
  for (const removal of finished) delete waiting[removalKey(removal)];
  useSeatRemovals.setState({ [relay]: { waiting, removed: [...current.removed, ...finished] } });
}

export function forgetRemovedSeats(relay: string) {
  const current = useSeatRemovals.getState()[relay];
  if (current?.removed.length) useSeatRemovals.setState({ [relay]: { ...current, removed: [] } });
}
