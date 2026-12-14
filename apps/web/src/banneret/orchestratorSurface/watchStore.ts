// Banneret Hub: the Setup tab's read of an orchestrator's mode. One slot for each orchestrator, shared by
// everything that shows it. The server is the authority: a save returns the status it now holds, and the
// tab reads again every half minute while it is open. The server refuses a session that is not a person's.
import { useEffect, useState } from "react";
import { create } from "zustand";
import {
  orchestratorWatchSettingsProblem,
  type OrchestratorWatchPatch,
  type OrchestratorWatchStatus,
} from "@t3tools/contracts";

import { rpcWatchClient, type WatchClient, type WatchTarget } from "./watchRpc";
import { watchProblemWord } from "./watchModel";

let installed: WatchClient | null = null;
/** Replaces the transport (tests); `null` returns to the machine's own. */
export function setWatchClient(client: WatchClient | null) {
  installed = client;
}
const client = () => installed ?? rpcWatchClient;

interface Slot {
  readonly status?: OrchestratorWatchStatus;
  readonly busy: boolean;
  readonly error?: { patch: OrchestratorWatchPatch; message: string };
  /** Keep the last known settings visible when a refresh fails. */
  readonly unavailable?: boolean;
}
const EMPTY: Slot = { busy: false };
const useSlots = create<{ slots: Readonly<Record<string, Slot>> }>(() => ({ slots: {} }));
const keyOf = (target: WatchTarget) =>
  `${target.environmentId}\u0000${target.scope}\u0000${target.threadId}`;
const change = (key: string, fn: (slot: Slot) => Slot) =>
  useSlots.setState(({ slots }) => ({ slots: { ...slots, [key]: fn(slots[key] ?? EMPTY) } }));
/** Forgets everything read (tests). */
export const forgetWatch = () => {
  pendingReads.clear();
  useSlots.setState({ slots: {} });
};

const POLL_MS = 30_000;
const fields = (error: unknown) => error as { code?: string; message?: string } | null;

// A poll can finish after a save or a newer poll. Only the latest read for this
// orchestrator may replace what the server last confirmed.
const pendingReads = new Map<string, symbol>();
async function read(target: WatchTarget) {
  const key = keyOf(target);
  if (useSlots.getState().slots[key]?.busy) return;
  const request = Symbol();
  pendingReads.set(key, request);
  try {
    const status = await client().read(target);
    if (pendingReads.get(key) !== request) return;
    change(key, (slot) => {
      const { unavailable: _gone, ...rest } = slot;
      return { ...rest, status };
    });
  } catch {
    if (pendingReads.get(key) === request) change(key, (slot) => ({ ...slot, unavailable: true }));
  } finally {
    if (pendingReads.get(key) === request) pendingReads.delete(key);
  }
}

async function save(target: WatchTarget, patch: OrchestratorWatchPatch) {
  const slot = useSlots.getState().slots[keyOf(target)];
  if (!slot?.status || slot.busy) return;
  const message = orchestratorWatchSettingsProblem({ ...slot.status.settings, ...patch });
  if (message) {
    change(keyOf(target), (current) => ({
      ...current,
      error: { patch, message: "Change not saved. " + message },
    }));
    return;
  }
  pendingReads.delete(keyOf(target));
  change(keyOf(target), (slot) => {
    const { error: _error, ...rest } = slot;
    return { ...rest, busy: true };
  });
  try {
    const status = await client().save(target, patch);
    change(keyOf(target), () => ({ status, busy: false }));
  } catch (error) {
    const problem = fields(error);
    change(keyOf(target), (slot) => ({
      ...slot,
      busy: false,
      error: { patch, message: watchProblemWord(problem?.code, problem?.message) },
    }));
  }
}

export function useWatch(target: WatchTarget) {
  const key = keyOf(target);
  const slot = useSlots((state) => state.slots[key] ?? EMPTY);
  const { environmentId, scope, threadId } = target;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- read the mode and keep it fresh while the tab is open
  useEffect(() => {
    const here = { environmentId, scope, threadId };
    void read(here);
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void read(here);
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [environmentId, scope, threadId]);
  return {
    status: slot.status,
    busy: slot.busy,
    error: slot.error,
    unavailable: slot.unavailable === true,
    save: (patch: OrchestratorWatchPatch) => save({ environmentId, scope, threadId }, patch),
  };
}

/** The current time, moved on every 15 seconds, for "2 min ago". A fixed time (tests) stays. */
export function useClock(fixed?: number) {
  const [now, setNow] = useState(() => fixed ?? Date.now());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a clock for relative times
  useEffect(() => {
    if (fixed !== undefined) return;
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, [fixed]);
  return fixed ?? now;
}
