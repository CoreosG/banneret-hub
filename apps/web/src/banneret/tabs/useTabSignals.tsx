// Banneret Hub: the live signals behind both tabs bars. A chat tab reads its own thread. A workspace
// tab collects its threads on every connected machine and, for the company on screen, what the
// company's relay lists. Following every joined company's relay is off by default.
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { isShownUnderParent } from "@t3tools/client-runtime/state/threads";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useEffect } from "react";

import { resolveThreadLastVisitedAt } from "../../components/Sidebar.logic";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useDelegatedUnderParent, useProjects, useQuietThreadShells } from "../../state/entities";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useUiStateStore } from "../../uiStateStore";
import { useHeldCallThreadKeys } from "../CallApprovals";
import { relayKey, useEnrolmentViews } from "../enrolmentStore";
import { featureEnabled, useFeatureChoices, useRelayFeature } from "../featuresStore";
import { useRelayFeedStore, watchFeed } from "../relayFeedStore";
import { useScratchOwners } from "../scratchOwnership";
import { effectiveWorkspaceId, workspaceIdForThread } from "../workspaces.logic";
import { useWorkspaces, useWorkspacesStore } from "../workspacesStore";
import {
  collectTabSignals,
  relayNeedEntries,
  shownMark,
  type SignalEntry,
  threadMark,
} from "./tabSignals.logic";
import { tabKeyOf } from "./workspaceTabs.logic";

/** Set to "1" in this browser's storage to follow companies that are not on screen. */
const FOLLOW_COMPANIES_KEY = "banneret:workspace-tabs:follow-company-needs";

function followsCompanies() {
  try {
    return localStorage.getItem(FOLLOW_COMPANIES_KEY) === "1";
  } catch {
    return false;
  }
}

const keyOf = (thread: EnvironmentThreadShell) =>
  threadKey({ environmentId: thread.environmentId, threadId: thread.id });

/** Read as the sidebar row reads it, so the tab's dot and the row agree. */
const visited = (thread: EnvironmentThreadShell, local: string | undefined) => ({
  ...thread,
  lastVisitedAt: resolveThreadLastVisitedAt(thread.lastVisitedAt, local),
});

/** The mark of one chat's tab; a tab with no thread (a page, a team chat) has none. */
export function useChatTabMark(shell: EnvironmentThreadShell | null, active: boolean) {
  const key = shell === null ? null : keyOf(shell);
  const localVisit = useUiStateStore((state) =>
    key === null ? undefined : state.threadLastVisitedAtById[key],
  );
  const now = useNowMinute();
  // A held tool call sets nothing on the thread, so it is read from the held calls.
  const held = useHeldCallThreadKeys();
  if (shell === null) return null;
  const mark = held.has(keyOf(shell)) ? "needs" : threadMark(visited(shell, localVisit), now);
  return shownMark(mark, active);
}

/** Each company workspace this machine has joined, with its relay. */
function useCompanyRelays() {
  const environmentId = usePrimaryEnvironmentId();
  const views = useEnrolmentViews(environmentId);
  const workspaces = useWorkspaces();
  if (environmentId === null) return [];
  return workspaces.flatMap((workspace) => {
    const view = views.find(
      (entry) =>
        entry.relayOrigin === workspace.relay?.origin &&
        entry.workspaceId === workspace.id &&
        entry.state === "configured",
    );
    return view
      ? [{ environmentId, relayOrigin: view.relayOrigin, workspaceId: workspace.id }]
      : [];
  });
}

/** Each tab's signals, by tab key. */
export function useWorkspaceTabSignals() {
  const threads = useQuietThreadShells();
  const underParent = useDelegatedUnderParent();
  const projects = useProjects();
  const workspaces = useWorkspaces();
  const owners = useScratchOwners((state) => state.byEnvironment);
  const localVisits = useUiStateStore((state) => state.threadLastVisitedAtById);
  const now = useNowMinute();
  const machine = usePrimaryEnvironmentId();
  const choices = useFeatureChoices((state) => (machine ? state[machine] : undefined));
  const feeds = useRelayFeedStore((state) => state.feeds);
  const relays = useCompanyRelays();
  const activeId = useWorkspacesStore((state) => state.activeId);
  const onScreen = effectiveWorkspaceId(activeId, workspaces);
  const follows = followsCompanies();
  // Held calls are read for the workspace on screen, whose tab they mark.
  const held = useHeldCallThreadKeys();

  const projectByKey = new Map(
    projects.map((project) => [`${project.environmentId}:${project.id}`, project]),
  );
  const tabOfThread = new Map<string, string>();
  const entries: SignalEntry[] = [];
  for (const thread of threads) {
    const project = projectByKey.get(`${thread.environmentId}:${thread.projectId}`);
    if (project === undefined || thread.archivedAt !== null) continue;
    const key = keyOf(thread);
    const owner = workspaceIdForThread(thread, project, workspaces, owners);
    // A thread whose owner was lost shows in no workspace, so it marks no tab.
    if (owner === undefined) continue;
    const tab = tabKeyOf(owner);
    tabOfThread.set(key, tab);
    // A thread shown under its parent raises its asks on the parent.
    const ref = { environmentId: thread.environmentId, threadId: thread.id };
    if (isShownUnderParent(ref, thread.lineage, underParent)) continue;
    const mark = held.has(key) ? "needs" : threadMark(visited(thread, localVisits[key]), now);
    if (mark !== null) entries.push({ tab, source: key, mark });
  }
  for (const { environmentId, relayOrigin, workspaceId } of relays) {
    // A feed nothing follows still holds what it last read, which may have been answered since.
    if (!follows && workspaceId !== onScreen) continue;
    const feed = feeds[relayKey({ environmentId, relayOrigin })];
    const featureOn = (feature: Parameters<typeof featureEnabled>[2]) =>
      featureEnabled(choices, workspaceId, feature);
    if (!feed?.joined || !feed.needs || !featureOn("needsYou")) continue;
    const tab = tabKeyOf(workspaceId);
    const threadSource = (threadId: string) =>
      threadKey({ environmentId, threadId: ThreadId.make(threadId) });
    entries.push(
      ...relayNeedEntries({
        tab,
        items: feed.needs,
        environmentId,
        threadIsHere: (threadId) => tabOfThread.get(threadSource(threadId)) === tab,
        featureOn,
        threadSource,
      }),
    );
  }
  return collectTabSignals(entries);
}

function CompanyNeedsWatch(props: { environmentId: EnvironmentId; relayOrigin: string }) {
  const { environmentId, relayOrigin } = props;
  const on = useRelayFeature(environmentId, relayOrigin, "needsYou");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows a company's relay feed while its tab can show what waits there
  useEffect(() => {
    if (!on) return;
    return watchFeed({ environmentId, relayOrigin }, { background: true });
  }, [on, environmentId, relayOrigin]);
  return null;
}

/** When turned on, follows every joined company's Needs you while the workspace tabs are up. */
export function CompanyNeedsWatchers() {
  const relays = useCompanyRelays();
  if (!followsCompanies()) return null;
  return relays.map((relay) => (
    <CompanyNeedsWatch
      key={relay.relayOrigin}
      environmentId={relay.environmentId}
      relayOrigin={relay.relayOrigin}
    />
  ));
}
