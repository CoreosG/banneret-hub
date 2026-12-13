// Banneret Hub: the company persona catalog per relay, and the one call the persona screens make.
// The server keeps the duty sessions; this store only caches what it last answered.
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  BANNERET_RELAY_FEED_WS_METHODS,
  type PersonaHubAction,
  type PersonaHubItem,
  type PersonaHubResult,
} from "@t3tools/contracts";
import { useEffect } from "react";
import { create } from "zustand";

import { connectionAtomRuntime } from "../../connection/runtime";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { relayKey, type RelayTarget } from "../enrolmentStore";
import { refusalMessage } from "./personas.logic";

const personaCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:personas",
  tag: BANNERET_RELAY_FEED_WS_METHODS.personas,
});

export const personaRpc = {
  async run(
    { environmentId, relayOrigin }: RelayTarget,
    action: PersonaHubAction,
  ): Promise<PersonaHubResult> {
    try {
      const result = await runAtomCommand(appAtomRegistry, personaCommand, {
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

interface CatalogEntry {
  readonly items: ReadonlyArray<PersonaHubItem> | null;
  readonly problem: string | null;
}

// Settings knows the relay. Private chats only name a thread on a machine,
// so a proposal there invalidates mounted memory lists on that machine.
const useMemoryChanges = create<Record<string, number>>(() => ({}));

export function memoryProposalsChanged(target: RelayTarget) {
  const key = relayKey(target);
  useMemoryChanges.setState((state) => ({ [key]: (state[key] ?? 0) + 1 }));
}

export function useMemoryRevision(target: RelayTarget | null) {
  return useMemoryChanges((state) =>
    target
      ? (state[relayKey(target)] ?? 0) + (state[relayKey({ ...target, relayOrigin: "" })] ?? 0)
      : 0,
  );
}

const usePersonasStore = create<{ catalogs: Record<string, CatalogEntry> }>(() => ({
  catalogs: {},
}));

const update = (target: RelayTarget, next: (entry: CatalogEntry) => CatalogEntry) =>
  usePersonasStore.setState((state) => {
    const key = relayKey(target);
    return {
      catalogs: {
        ...state.catalogs,
        [key]: next(state.catalogs[key] ?? { items: null, problem: null }),
      },
    };
  });

async function refreshCatalog(target: RelayTarget) {
  const result = await personaRpc.run(target, { kind: "catalog" });
  update(target, (entry) =>
    result.kind === "catalog"
      ? { items: result.items, problem: null }
      : { ...entry, problem: refusalMessage(result) },
  );
}

/** Runs one action; a persona answer replaces that persona in the catalog. */
export async function runPersonaAction(target: RelayTarget, action: PersonaHubAction) {
  const result = await personaRpc.run(target, action);
  if (action.kind === "decideMemory" && result.kind === "settings") memoryProposalsChanged(target);
  if (result.kind === "persona")
    update(target, (entry) => ({
      ...entry,
      items:
        entry.items?.map((item) => (item.id === result.item.id ? result.item : item)) ??
        entry.items,
    }));
  // A refusal can mean the duty moved, and a rename shows in the catalog: read it again.
  else if (
    refusalMessage(result) !== null ||
    (action.kind === "saveSettings" && action.change.name !== undefined)
  )
    void refreshCatalog(target);
  return result;
}

const REFRESH_MS = 30_000;

/** The catalog, refreshed on open, when the feed's revision moves, and every 30 seconds while shown. */
export function usePersonaCatalog(target: RelayTarget | null, revision: number) {
  const key = target === null ? null : relayKey(target);
  const entry = usePersonasStore((state) => (key === null ? undefined : state.catalogs[key]));
  const environmentId = target?.environmentId;
  const relayOrigin = target?.relayOrigin;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the relay's persona catalog while a persona screen is shown
  useEffect(
    () => {
      if (environmentId === undefined || relayOrigin === undefined) return;
      const read = () => void refreshCatalog({ environmentId, relayOrigin });
      read();
      const timer = window.setInterval(read, REFRESH_MS);
      return () => window.clearInterval(timer);
    },
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A moved feed revision may mean the duty moved, so the catalog is read again.
    [environmentId, relayOrigin, revision],
  );
  return entry ?? { items: null, problem: null };
}

/** Forgets every cached catalog, for tests that start a new company. */
export const resetPersonaCatalogs = () => usePersonasStore.setState({ catalogs: {} });
