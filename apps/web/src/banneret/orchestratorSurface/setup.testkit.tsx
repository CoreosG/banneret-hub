// Banneret Hub: fixtures for the Setup tab's browser tests. Made-up data ("person-a"); percentages only.
import type { OrchestratorWatchPatch, OrchestratorWatchStatus } from "@t3tools/contracts";
import type { OrchestratorWatchSettings } from "@t3tools/contracts";
import { DEFAULT_ORCHESTRATOR_WATCH_SETTINGS } from "@t3tools/contracts";

import { account, status as usageStatus } from "../usageGuard/fixtures.testkit";
import type { SetupAccessRef, SetupTab } from "@t3tools/contracts";
import type { SetupClient, SetupTarget } from "./setupRpc";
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

const hours = (n: number) => new Date(NOW + n * 3_600_000).toISOString();

/** What the machine reads for a company's orchestrator: its own machines enrolled there, and its rules. */
export const companySetup = (): SetupTab => ({
  machines: [
    {
      id: "b1",
      name: "Build machine 1",
      group: "company",
      online: true,
      offlineSince: null,
      loadPercent: 94,
      diskPercent: 48,
      warning: "Heavy load: new agents will wait.",
    },
    {
      id: "b2",
      name: "Build machine 2",
      group: "company",
      online: false,
      offlineSince: hours(-2),
      loadPercent: null,
      diskPercent: null,
      warning: null,
    },
  ],
  access: [],
  rules: [
    {
      title: "export-invoices",
      description: "Turns a billing export into a report",
      source: "Company",
      skill: true,
      locked: true,
    },
    {
      title: "write-release-notes",
      description: "Drafts release notes from merged pull requests",
      source: "Project",
      skill: true,
      locked: false,
    },
    {
      title: "review-changes",
      description: "Reviews a pull request before merge",
      source: "Built-in",
      skill: true,
      locked: false,
    },
  ],
});

/** What the machine reads for the Personal orchestrator: its own devices, the links and grants, its skills. */
export const personalSetup = (): SetupTab => ({
  machines: [
    {
      id: "this-machine",
      name: "This machine",
      group: "own",
      online: true,
      offlineSince: null,
      loadPercent: 31,
      diskPercent: 93,
      warning: "Disk is almost full: new agents may fail to save work.",
    },
  ],
  access: [
    {
      direction: "reach",
      ref: { type: "link", environmentId: "laptop" as never },
      title: "Work laptop",
      access: "full-access",
      expiresAt: hours(24 * 6),
      state: "active",
    },
    {
      direction: "reach",
      ref: { type: "link", environmentId: "old-desk" as never },
      title: "Old desk",
      access: "approval-required",
      expiresAt: hours(-48),
      state: "expired",
    },
    {
      direction: "reached",
      ref: { type: "grant", linkId: "l1", threadId: "t1" as never },
      title: "Plan the release",
      access: null,
      expiresAt: null,
      state: "active",
    },
  ],
  rules: [
    {
      title: "weekly-report",
      description: "Collects the week into one note",
      source: "Personal",
      skill: true,
      locked: false,
    },
    {
      title: "review-changes",
      description: "Reviews a pull request before merge",
      source: "Built-in",
      skill: true,
      locked: false,
    },
  ],
});

const sameRef = (a: SetupAccessRef, b: SetupAccessRef) => JSON.stringify(a) === JSON.stringify(b);

/** A transport that keeps one tab, drops what is removed, and records every call. */
export function fakeSetup(initial: SetupTab) {
  let current = initial;
  const removed: SetupAccessRef[] = [];
  const reads: SetupTarget[] = [];
  let refuse: { code: string; message: string } | null = null;
  let broken = false;
  let holding = false;
  const waiting: Array<() => void> = [];
  const client: SetupClient = {
    read: async (target) => {
      reads.push(target);
      if (broken) throw new Error("offline");
      const answer = current;
      // A held read answers with what the machine held when it began, however late it comes back.
      if (holding) await new Promise<void>((resolve) => waiting.push(resolve));
      return answer;
    },
    remove: async (_target, access) => {
      if (refuse) throw Object.assign(new Error(refuse.message), { code: refuse.code });
      removed.push(access);
      current = { ...current, access: current.access.filter((row) => !sameRef(row.ref, access)) };
      return current;
    },
  };
  return {
    client,
    removed,
    reads,
    refuseWith: (code: string, message = "refused") => void (refuse = { code, message }),
    breakReads: () => void (broken = true),
    /** Reads begun from now on wait for `release`. */
    holdReads: () => void (holding = true),
    release: () => {
      holding = false;
      for (const resolve of waiting.splice(0)) resolve();
    },
  };
}
