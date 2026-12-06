// Banneret Hub: the Setup tab's read of an orchestrator's machines, access and rules. One slot for each
// orchestrator. The server is the authority: removing access returns the tab as it then stands, and the tab
// is read again every half minute while it is open. Nothing is read for a session that is not a person's.
import { useEffect } from "react";
import { create } from "zustand";
import type { SetupAccessRef, SetupTab } from "@t3tools/contracts";

import { setupProblemWord } from "./setupModel";
import { rpcSetupClient, type SetupClient, type SetupTarget } from "./setupRpc";

let installed: SetupClient | null = null;
/** Replaces the transport (tests); `null` returns to the machine's own. */
export function setSetupClient(client: SetupClient | null) {
  installed = client;
}
const client = () => installed ?? rpcSetupClient;

interface Slot {
  readonly tab?: SetupTab;
  readonly busy: boolean;
  readonly error?: string;
}
const EMPTY: Slot = { busy: false };
const useSlots = create<{ slots: Readonly<Record<string, Slot>> }>(() => ({ slots: {} }));
const keyOf = (target: SetupTarget) =>
  `${target.environmentId}\u0000${target.scope}\u0000${target.threadId}`;
const change = (key: string, fn: (slot: Slot) => Slot) =>
  useSlots.setState(({ slots }) => ({ slots: { ...slots, [key]: fn(slots[key] ?? EMPTY) } }));
/** Forgets everything read (tests). */
export const forgetSetup = () => {
  versions.clear();
  useSlots.setState({ slots: {} });
};

/** Bumped by every removal, so a read that began before one never replaces what the removal returned. */
const versions = new Map<string, number>();
const versionOf = (key: string) => versions.get(key) ?? 0;
const bump = (key: string) => void versions.set(key, versionOf(key) + 1);

const POLL_MS = 30_000;
const fields = (error: unknown) => error as { code?: string; message?: string } | null;

async function read(target: SetupTarget) {
  const key = keyOf(target);
  const began = versionOf(key);
  try {
    const tab = await client().read(target);
    if (versionOf(key) !== began) return;
    change(key, (slot) => ({ ...slot, tab }));
  } catch {
    if (versionOf(key) !== began) return;
    // A tab that cannot be read draws nothing rather than a guess; the next read tries again.
    change(key, ({ tab: _gone, ...slot }) => slot);
  }
}

async function remove(target: SetupTarget, access: SetupAccessRef) {
  change(keyOf(target), ({ error: _error, ...slot }) => ({ ...slot, busy: true }));
  // A read already under way predates this removal and may still list the entry: it is dropped.
  bump(keyOf(target));
  try {
    const tab = await client().remove(target, access);
    bump(keyOf(target));
    change(keyOf(target), ({ error: _error, ...slot }) => ({ ...slot, tab, busy: false }));
  } catch (error) {
    bump(keyOf(target));
    const problem = fields(error);
    change(keyOf(target), (slot) => ({
      ...slot,
      busy: false,
      error: setupProblemWord(problem?.code, problem?.message),
    }));
    // The entry may already be gone; show what is there now.
    if (problem?.code === "not_found") await read(target);
  }
}

/** `enabled` is a verified person's session that may operate: any other session reads nothing. */
export function useSetupTab(target: SetupTarget, enabled: boolean) {
  const key = keyOf(target);
  const slot = useSlots((state) => state.slots[key] ?? EMPTY);
  const { environmentId, scope, threadId } = target;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- read the tab and keep it fresh while it is open
  useEffect(() => {
    if (!enabled) return;
    const here = { environmentId, scope, threadId };
    void read(here);
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void read(here);
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [enabled, environmentId, scope, threadId]);
  return {
    tab: enabled ? slot.tab : undefined,
    busy: slot.busy,
    error: enabled ? slot.error : undefined,
    remove: (access: SetupAccessRef) => remove({ environmentId, scope, threadId }, access),
  };
}
