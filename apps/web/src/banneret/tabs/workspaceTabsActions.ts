import { scratchDraftOwner, useScratchOwners } from "../scratchOwnership";
// Banneret Hub: what a click on a workspace tab and the "Tabs show" setting do to the router and
// the stores.
import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { sortThreads } from "@t3tools/client-runtime/state/thread-sort";
import { EnvironmentId, type BanneretWorkspace, type ScopedThreadRef } from "@t3tools/contracts";
import type { AnyRouter } from "@tanstack/react-router";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";

import { DraftId, useComposerDraftStore } from "../../composerDraftStore";
import { createNewThreadHandler } from "../../hooks/useHandleNewThread";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import {
  readDelegatedUnderParent,
  readProject,
  readProjects,
  readThreadShell,
  readThreadShells,
} from "../../state/entities";
import { environmentThreadStateAtom } from "../../state/threads";
import { waitForAtomValue } from "../../state/waitForAtomValue";
import { relayKey, useEnrolmentStore } from "../enrolmentStore";
import { offersSection } from "../relayFeed.logic";
import { useRelayFeedStore } from "../relayFeedStore";
import {
  resolveWorkspaces,
  isWorkspaceScratch,
  workspaceIdForThread,
  workspaceIdForProject,
  type ActiveWorkspaceId,
} from "../workspaces.logic";
import { featureForPage, readFeature } from "../featuresStore";
import { setActiveWorkspace, useWorkspacesStore } from "../workspacesStore";
import { toScopedRef } from "./tabActions";
import { resumeChatTabs } from "./tabsRoute";
import { tabKeyOf, type WorkspaceRoute } from "./workspaceTabs.logic";
import {
  beginSelection,
  endSelection,
  isLatestSelection,
  setSavedTabsMode,
  useWorkspaceTabsStore,
} from "./workspaceTabsStore";

/** The machines as they were when the tab was clicked. */
export interface TabMachines {
  readonly primary: EnvironmentId | null;
  readonly connected: ReadonlyArray<EnvironmentId>;
}

/** How long the thread's own load may take to say that a chat the shell does not list is gone. */
const THREAD_READ_TIMEOUT_MS = 5_000;

function liveWorkspaces(): BanneretWorkspace[] {
  const { local, byEnvironment } = useWorkspacesStore.getState();
  return resolveWorkspaces(local, ...Object.values(byEnvironment));
}

/** Personal, or a workspace that has not been deleted. */
const isLive = (id: ActiveWorkspaceId) =>
  id === null || liveWorkspaces().some((workspace) => workspace.id === id);

/** Whether the workspace tab can resume this thread or draft. */
function projectIsIn(
  environmentId: EnvironmentId,
  projectId: string,
  threadId: string,
  id: ActiveWorkspaceId,
  draftKey?: string | null,
) {
  const project = readProject(scopeProjectRef(environmentId, projectId as never));
  if (project === null) return true;
  if (isWorkspaceScratch(project) && draftKey !== undefined)
    return (scratchDraftOwner(draftKey) ?? null) === id;
  return (
    workspaceIdForThread(
      { environmentId, id: threadId },
      project,
      liveWorkspaces(),
      useScratchOwners.getState().byEnvironment,
    ) === id
  );
}

/**
 * Whether a server thread is still a chat of this workspace. The shell leaves out archived,
 * deleted and older settled threads alike, so for one it does not list the thread's own load
 * decides, as the thread route does. When that load gives no answer, the route is left to decide.
 */
async function threadStillThere(ref: ScopedThreadRef, id: ActiveWorkspaceId): Promise<boolean> {
  const shell = readThreadShell(ref);
  if (shell !== null) {
    return (
      shell.deletedAt === null &&
      shell.archivedAt === null &&
      projectIsIn(shell.environmentId, shell.projectId, shell.id, id)
    );
  }
  const draft = useComposerDraftStore.getState().getDraftSessionByRef(ref);
  if (draft !== null)
    return projectIsIn(
      draft.environmentId,
      draft.projectId,
      draft.threadId,
      id,
      draft.logicalProjectKey,
    );
  let there = true;
  await waitForAtomValue({
    registry: appAtomRegistry,
    atom: environmentThreadStateAtom(ref.environmentId, ref.threadId),
    predicate: (result) => {
      if (!AsyncResult.isSuccess(result)) return false;
      const { status, data, error } = result.value;
      if (status === "deleted") {
        there = false;
        return true;
      }
      const thread = Option.getOrNull(data)?.thread;
      if (thread !== undefined) {
        there =
          thread.deletedAt === null &&
          thread.archivedAt === null &&
          projectIsIn(ref.environmentId, thread.projectId, thread.id, id);
      }
      // Saved detail may predate an archive, so only the live one settles it.
      return (status === "live" && thread !== undefined) || Option.isSome(error);
    },
    timeoutMs: THREAD_READ_TIMEOUT_MS,
  });
  return there;
}

/** Whether a workspace's last route can be shown again: its chat is not gone. */
async function canResume(
  route: WorkspaceRoute,
  id: ActiveWorkspaceId,
  machines: TabMachines,
): Promise<boolean> {
  const feature = featureForPage(route.href);
  if (feature && machines.primary && !readFeature(machines.primary, id, feature)) return false;
  const connected = (environmentId: string) =>
    machines.connected.includes(EnvironmentId.make(environmentId));
  if (route.href.startsWith("/draft/")) {
    const drafts = useComposerDraftStore.getState();
    const draftId = DraftId.make(route.href.slice("/draft/".length));
    const session = drafts.getDraftSession(draftId);
    if (session !== null) {
      return (
        connected(session.environmentId) &&
        projectIsIn(
          session.environmentId,
          session.projectId,
          session.threadId,
          id,
          session.logicalProjectKey,
        )
      );
    }
    // A sent draft's address leads to its thread.
    const sent = drafts.getPromotedDraftRedirect(draftId);
    return sent !== null && connected(sent.environmentId) && (await threadStillThere(sent, id));
  }
  const ref = toScopedRef(route);
  if (ref === null) return true;
  return connected(ref.environmentId) && (await threadStillThere(ref, id));
}

/** Whether this machine's sidebar shows a Today row for the workspace. */
function offersToday(workspace: BanneretWorkspace, primary: EnvironmentId | null) {
  const relayOrigin = workspace.relay?.origin;
  if (relayOrigin === undefined || primary === null || !readFeature(primary, workspace.id, "today"))
    return false;
  const joined = useEnrolmentStore
    .getState()
    .views[primary]?.some(
      (view) =>
        view.relayOrigin === relayOrigin &&
        view.state === "configured" &&
        view.workspaceId === workspace.id,
    );
  if (joined !== true) return false;
  const feed =
    useRelayFeedStore.getState().feeds[relayKey({ environmentId: primary, relayOrigin })];
  // Until the relay's capabilities are read its rows show, so Today counts as offered.
  return feed === undefined || offersSection(feed, "today");
}

/** The newest chat of the workspace's own projects on a connected machine. */
function newestChat(id: ActiveWorkspaceId, machines: TabMachines): ScopedThreadRef | null {
  const workspaces = liveWorkspaces();
  const owners = useScratchOwners.getState().byEnvironment;
  const delegated = readDelegatedUnderParent();
  const own = readThreadShells().filter((shell) => {
    if (shell.deletedAt !== null || shell.archivedAt !== null) return false;
    if (!machines.connected.includes(shell.environmentId)) return false;
    if (delegated.has(scopedThreadKey(scopeThreadRef(shell.environmentId, shell.id)))) return false;
    const project = readProject(scopeProjectRef(shell.environmentId, shell.projectId));
    return project !== null && workspaceIdForThread(shell, project, workspaces, owners) === id;
  });
  const newest = sortThreads(own, "updated_at")[0];
  return newest === undefined ? null : scopeThreadRef(newest.environmentId, newest.id);
}

/**
 * Where a new draft goes: the workspace's first project, or a No project home, which every
 * workspace shows (the primary machine's first). Null when neither is on a connected machine.
 */
function draftProject(id: ActiveWorkspaceId, machines: TabMachines) {
  const workspaces = liveWorkspaces();
  const usable = readProjects().filter((p) => machines.connected.includes(p.environmentId));
  return (
    usable.find((p) => !p.isScratch && workspaceIdForProject(p, workspaces) === id) ??
    usable.find((p) => p.isScratch && p.environmentId === machines.primary) ??
    usable.find((p) => p.isScratch) ??
    null
  );
}

/**
 * A click on a workspace tab: the workspace becomes active, as in the switcher, and its last route
 * comes back. Without one that can be shown: Today for a company that offers it, else its newest
 * chat, else a new draft. The switcher uses Home as its fallback when leaving a foreign chat.
 * A later click, switch or navigation made meanwhile wins.
 */
export async function selectWorkspaceTab(
  router: AnyRouter,
  id: ActiveWorkspaceId,
  machines: TabMachines,
  options?: { readonly homeFallback: true },
) {
  // A tab can still be on screen while its workspace is being deleted.
  if (!isLive(id)) return;
  const selection = beginSelection();
  // Read before the switch changes anything.
  const last = useWorkspaceTabsStore.getState().lastRoutes[tabKeyOf(id)];
  let stopWatching = () => {};
  try {
    setActiveWorkspace(id);
    const from = router.state.location.href;
    // The page stays inert only for this click's own wait: a navigation it did not cause (a
    // sidebar chat, the switcher) ends it, since the person has moved on.
    let ownNavigation = false;
    stopWatching = router.subscribe("onResolved", () => {
      if (!ownNavigation && router.state.location.href !== from) endSelection(selection);
    });
    const resumable = last !== undefined && (await canResume(last, id, machines));
    const overtaken =
      !isLatestSelection(selection) ||
      !isLive(id) ||
      useWorkspacesStore.getState().activeId !== id ||
      router.state.location.href !== from;
    if (overtaken) return;
    ownNavigation = true;
    if (resumable) {
      await router.navigate({ href: last.href, replace: options?.homeFallback === true });
      return;
    }
    if (options?.homeFallback) {
      await router.navigate({ to: "/", replace: true });
      return;
    }
    const workspace = liveWorkspaces().find((candidate) => candidate.id === id);
    if (workspace !== undefined && offersToday(workspace, machines.primary)) {
      await router.navigate({ href: "/today" });
      return;
    }
    const chat = newestChat(id, machines);
    if (chat !== null) {
      await router.navigate({ href: `/${chat.environmentId}/${chat.threadId}` });
      return;
    }
    const project = draftProject(id, machines);
    if (project === null) return;
    await createNewThreadHandler(router)(scopeProjectRef(project.environmentId, project.id));
  } finally {
    stopWatching();
    endSelection(selection);
  }
}

/** Tabs show: Workspaces. Nothing moves: the chat in front stays. */
export const showWorkspaceTabs = () => setSavedTabsMode("workspaces");

/** Tabs show: Chats. The chats tabs are as they were left, plus the view in front. */
export function showChatTabs() {
  setSavedTabsMode("chats");
  resumeChatTabs();
}
