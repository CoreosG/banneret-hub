// Banneret Hub: fixtures for the Setup tab's browser tests. Made-up data ("person-a"); percentages only.
import type { OrchestratorWatchPatch, OrchestratorWatchStatus } from "@t3tools/contracts";
import type { OrchestratorWatchSettings } from "@t3tools/contracts";
import { DEFAULT_ORCHESTRATOR_WATCH_SETTINGS } from "@t3tools/contracts";

import { account, status as usageStatus } from "../usageGuard/fixtures.testkit";
import type { WatchClient, WatchTarget } from "./watchRpc";

/** The moment the tab is read at; relative times count from it. */
export const NOW = Date.parse("2026-12-06T10:00:00.000Z");
const minutes = (n: number) => new Date(NOW + n * 60_000).toISOString();

export const watchStatus = (
  settings: Partial<OrchestratorWatchSettings> = {},
  rest: Partial<OrchestratorWatchStatus> = {},
): OrchestratorWatchStatus => {
  const proactive = (settings.mode ?? "reactive") === "proactive";
  return {
    settings: { ...DEFAULT_ORCHESTRATOR_WATCH_SETTINGS, ...settings },
    lastCheckAt: proactive ? minutes(-2) : null,
    nextCheckAt: proactive ? minutes(8) : null,
    lastWakeAt: proactive ? minutes(-19) : null,
    lastWakeReason: proactive ? "a pull request check failed" : null,
    wakesThisHour: proactive ? 1 : 0,
    waiting: null,
    pendingChanges: 0,
    unavailable: [],
    ...rest,
  };
};

/** A transport that keeps one status and records every call. */
export function fakeWatch(initial: OrchestratorWatchStatus) {
  let current = initial;
  /** What each save sent: only the fields it changed. */
  const saved: OrchestratorWatchPatch[] = [];
  const reads: WatchTarget[] = [];
  let refuse: { code: string; message: string } | null = null;
  let broken = false;
  const client: WatchClient = {
    read: async (target) => {
      reads.push(target);
      if (broken) throw new Error("offline");
      return current;
    },
    save: async (_target, patch) => {
      if (refuse) throw Object.assign(new Error(refuse.message), { code: refuse.code });
      saved.push(patch);
      // The server merges the named fields onto what it holds.
      current = {
        ...current,
        settings: { ...current.settings, ...patch } as OrchestratorWatchSettings,
      };
      return current;
    },
  };
  return {
    client,
    saved,
    reads,
    refuseWith: (code: string, message = "refused") => void (refuse = { code, message }),
    breakReads: () => void (broken = true),
  };
}

/** The usage guard's status for the workspace under test. */
export const usageFor = (workspaceId: string) => {
  const base = usageStatus();
  return {
    ...base,
    accounts: [
      ...base.accounts.map((entry) => ({
        ...entry,
        workspaces: entry.workspaces.filter((view) => view.workspaceId === workspaceId),
      })),
      account("extra:person-a", "Gemini · person-a", { enabled: false }),
    ].filter((entry) => entry.workspaces.length > 0),
  };
};
