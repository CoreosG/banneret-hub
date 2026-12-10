// Banneret Hub: the live signals behind both tabs bars. A chat tab reads its own thread. A workspace
// tab collects its threads on every connected machine and, for a company, what the company's relay
// lists, which the bar follows for every joined company, not only the one on screen.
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
import { relayKey, useEnrolmentViews } from "../enrolmentStore";
import { featureEnabled, useFeatureChoices, useRelayFeature } from "../featuresStore";
import { useRelayFeedStore, watchFeed } from "../relayFeedStore";
import { useScratchOwners } from "../scratchOwnership";
import { workspaceIdForThread } from "../workspaces.logic";
import { useWorkspaces } from "../workspacesStore";
import {
  collectTabSignals,
  relayNeedEntries,
  shownMark,
  type SignalEntry,
  threadMark,
} from "./tabSignals.logic";
import { tabKeyOf } from "./workspaceTabs.logic";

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
  return shell === null ? null : shownMark(threadMark(visited(shell, localVisit), now), active);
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
    const mark = threadMark(visited(thread, localVisits[key]), now);
    if (mark !== null) entries.push({ tab, source: key, mark });
  }
  for (const { environmentId, relayOrigin, workspaceId } of relays) {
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

/** Follows every joined company's Needs you while the workspace tabs are up. */
export function CompanyNeedsWatchers() {
  return useCompanyRelays().map((relay) => (
    <CompanyNeedsWatch
      key={relay.relayOrigin}
      environmentId={relay.environmentId}
      relayOrigin={relay.relayOrigin}
    />
  ));
}
