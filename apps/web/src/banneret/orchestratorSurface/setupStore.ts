// Banneret Hub: the Setup tab's read of an orchestrator's machines, access and rules. One slot for each
// orchestrator. The server is the authority: removing access returns the tab as it then stands, and the tab
// is read again every half minute while it is open. Nothing is read for a session that is not a person's.
import { useEffect, useState } from "react";
import { create } from "zustand";
import type { SetupAccessRef, SetupTab } from "@t3tools/contracts";

import type { MachineListBlock } from "../enterprise.logic";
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

/** Whether the tab was read and is now what is shown. */
async function read(target: SetupTarget) {
  const key = keyOf(target);
  const began = versionOf(key);
  try {
    const tab = await client().read(target);
    if (versionOf(key) !== began) return false;
    change(key, (slot) => ({ ...slot, tab }));
    return true;
  } catch {
    if (versionOf(key) !== began) return false;
    // A tab that cannot be read draws nothing rather than a guess; the next read tries again.
    change(key, ({ tab: _gone, ...slot }) => slot);
    return false;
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

/**
 * `enabled` is a verified person's session that may operate: any other session reads nothing.
 * `block` is why the company's relay cannot list machines now. The answered `relayBlock` holds from
 * then until a read begun after the relay recovered has landed: until then the company's machines are
 * old, or missing because the relay did not give them.
 */
export function useSetupTab(target: SetupTarget, enabled: boolean, block: MachineListBlock | null) {
  const key = keyOf(target);
  const slot = useSlots((state) => state.slots[key] ?? EMPTY);
  const { environmentId, scope, threadId } = target;
  const [relayBlock, setRelayBlock] = useState<MachineListBlock | null>(null);
  if (block !== null && block !== relayBlock) setRelayBlock(block);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- read the tab and keep it fresh while it is open
  useEffect(() => {
    if (!enabled) return;
    const here = { environmentId, scope, threadId };
    let current = true;
    const refresh = async () => {
      if ((await read(here)) && current && block === null) setRelayBlock(null);
    };
    // A read begun before the relay's state changed must not replace what this one finds.
    bump(keyOf(here));
    void refresh();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, POLL_MS);
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [enabled, environmentId, scope, threadId, block]);
  return {
    relayBlock,
    tab: enabled ? slot.tab : undefined,
    busy: slot.busy,
    error: enabled ? slot.error : undefined,
    remove: (access: SetupAccessRef) => remove({ environmentId, scope, threadId }, access),
  };
}
