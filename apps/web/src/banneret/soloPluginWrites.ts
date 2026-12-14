// Banneret Hub: a Solo plugin write outlives the list that started it, which remounts per visit.
// idle -> writing (no second write) -> ended (revision grows, older list reads are stale) -> idle,
// once one view has read the list and taken the outcome. In memory only, and never a token.
import type { EnvironmentId, PluginTarget } from "@t3tools/contracts";
import { create } from "zustand";

export type PluginWrite = "add" | { readonly remove: string };

export interface PluginWriteOutcome {
  readonly notice?: string;
  readonly error?: string;
  readonly versionRefused?: string;
}

interface Entry {
  readonly revision: number;
  readonly writing: PluginWrite | null;
  readonly outcome: PluginWriteOutcome | null;
}

const idle: Entry = { revision: 0, writing: null, outcome: null };

const useEntries = create<Readonly<Record<string, Entry>>>(() => ({}));

export const pluginScope = (environmentId: EnvironmentId, workspaceId: PluginTarget) =>
  JSON.stringify([environmentId, workspaceId]);

export const usePluginWrite = (scope: string) => useEntries((entries) => entries[scope] ?? idle);

export const readPluginWrite = (scope: string) => useEntries.getState()[scope] ?? idle;

/** `send` must not reject. Returns nothing when the scope already has a write out. */
export async function writePlugins(
  scope: string,
  writing: PluginWrite,
  send: () => Promise<PluginWriteOutcome>,
) {
  const { revision, writing: current } = readPluginWrite(scope);
  if (current) return undefined;
  useEntries.setState({ [scope]: { revision, writing, outcome: null } });
  const outcome = await send();
  useEntries.setState({ [scope]: { revision: revision + 1, writing: null, outcome } });
  return outcome;
}

export function takePluginOutcome(scope: string) {
  const entry = readPluginWrite(scope);
  if (entry.outcome) useEntries.setState({ [scope]: { ...entry, outcome: null } });
  return entry.outcome;
}
