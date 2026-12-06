// Banneret Hub: the main orchestrator lives in its sidebar row above the thread list, not twice. The
// row says which thread it shows while it is mounted, and the sidebar's list leaves that thread out.
// The command palette still finds it.
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useEffect } from "react";
import { create } from "zustand";

const useShown = create<{ readonly keys: ReadonlyMap<string, number> }>(() => ({
  keys: new Map(),
}));
const keyOf = (environmentId: EnvironmentId | string, threadId: ThreadId | string) =>
  `${environmentId}:${threadId}`;

/** Marks `threadId` as shown by a mounted orchestrator row; `null` marks nothing. */
export function useShowsOrchestrator(environmentId: EnvironmentId, threadId: ThreadId | null) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the sidebar list hides the thread only while this row is mounted to show it
  useEffect(() => {
    if (threadId === null) return;
    const key = keyOf(environmentId, threadId);
    useShown.setState(({ keys }) => ({ keys: new Map(keys).set(key, (keys.get(key) ?? 0) + 1) }));
    return () =>
      useShown.setState(({ keys }) => {
        const next = new Map(keys);
        const count = (next.get(key) ?? 1) - 1;
        if (count > 0) next.set(key, count);
        else next.delete(key);
        return { keys: next };
      });
  }, [environmentId, threadId]);
}

/** The sidebar's threads without the ones an orchestrator row above them already shows. */
export function useWithoutShownOrchestrators<
  T extends { readonly environmentId: EnvironmentId; readonly id: ThreadId },
>(threads: ReadonlyArray<T>): ReadonlyArray<T> {
  const keys = useShown((state) => state.keys);
  if (keys.size === 0) return threads;
  return threads.filter((thread) => !keys.has(keyOf(thread.environmentId, thread.id)));
}
