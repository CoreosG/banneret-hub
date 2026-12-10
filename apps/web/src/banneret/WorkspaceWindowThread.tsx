// Banneret Hub: a thread or draft in a workspace window, shown the way a thread pop-out shows it.
// The right panel and the terminal drawer belong to the full thread view in the main window.
import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { Navigate, useRouter } from "@tanstack/react-router";
import { useEffect, useRef, type ReactNode } from "react";

import ChatView from "../components/ChatView";
import { BackgroundThreadContext } from "../components/chat/backgroundThread";
import { PoppedOutThreadState } from "../components/ThreadPopoutHost";
import { useOpenThreadFamily } from "../components/ThreadRouteView";
import { SidebarInset } from "../components/ui/sidebar";
import { ComposerHandleContext } from "../composerHandleContext";
import { useComposerDraftStore, type DraftId } from "../composerDraftStore";
import { useDiffPanelStore } from "../diffPanelStore";
import { useStableCallback } from "../hooks/useStableCallback";
import { useOwnerWindow } from "../lib/ownerWindow";
import type { SideChatParentPanel } from "../lib/sideChatPane";
import { useRightPanelStore } from "../rightPanelStore";
import { useAnyEnvironmentHiding, useQuietThreadShell } from "../state/entities";
import { useEnvironmentShellStatus } from "../state/shell";
import { environmentThreadShells, useEnvironmentThread } from "../state/threads";
import { useThreadPopout } from "../threadPopoutStore";
import {
  buildThreadRouteParams,
  isThreadRouteSnapshotAuthoritative,
  resolveThreadRouteRenderState,
  type ThreadRouteTarget,
} from "../threadRoutes";
import { useThreadWorkspaceVerdict } from "./PopoutWorkspace";
import { useBoundWorkspaceWindow } from "./workspaceWindowStore";
import { useWorkspaceBinding } from "./workspaceScope";

export default function WorkspaceWindowThread({ target }: { target: ThreadRouteTarget }) {
  return target.kind === "server" ? (
    <ServerThread threadRef={target.threadRef} />
  ) : (
    <DraftThread draftId={target.draftId} />
  );
}

/** The embedded chat's frame. The attribute is how it knows the keyboard is meant for it. */
function ThreadFrame({ children }: { children?: ReactNode }) {
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div data-side-chat-pane className="flex min-h-0 flex-1 flex-col">
        <BackgroundThreadContext value>
          <ComposerHandleContext value={null}>{children}</ComposerHandleContext>
        </BackgroundThreadContext>
      </div>
    </SidebarInset>
  );
}

/** Shows this window's page in the main window, which asks to switch workspace if it has to. */
function useOpenInMainWindow() {
  const router = useRouter();
  const mainRouter = useBoundWorkspaceWindow()?.mainRouter;
  return useStableCallback(() => {
    void window.desktopBridge?.revealWindow();
    mainRouter?.history.push(router.state.location.href);
  });
}

/** What the embedded chat cannot show itself, it opens in the main window's thread view. */
function useMainWindowPanel(threadRef: ScopedThreadRef): SideChatParentPanel {
  const openInMainWindow = useOpenInMainWindow();
  const view = useOwnerWindow();
  const key = scopedThreadKey(threadRef);
  const panelOpen = useRightPanelStore((state) => state.byThreadKey[key]?.isOpen === true);
  const panelActions = useRightPanelStore((state) => state.userActionRevisionByThreadKey[key] ?? 0);
  const seenActions = useRef(panelActions);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows a file, pull request, preview or diff opened here to the right panel, which only the main window draws
  useEffect(() => {
    if (panelActions === seenActions.current) return;
    seenActions.current = panelActions;
    // The main window's own panel actions move the same counter.
    if (panelOpen && view.document.hasFocus()) openInMainWindow();
  }, [openInMainWindow, panelActions, panelOpen, view]);
  return {
    hostRef: threadRef,
    openToolDiff: (diff) => {
      useDiffPanelStore.getState().selectToolCall(threadRef, diff);
      useRightPanelStore.getState().open(threadRef, "diff");
    },
    runShellCommand: openInMainWindow,
  };
}

function ServerThread({ threadRef }: { threadRef: ScopedThreadRef }) {
  const verdict = useThreadWorkspaceVerdict({ kind: "server", threadRef }, useWorkspaceBinding());
  const shell = useQuietThreadShell(threadRef);
  const status = useEnvironmentShellStatus(threadRef.environmentId);
  const authoritative = isThreadRouteSnapshotAuthoritative(status);
  useOpenThreadFamily(threadRef, shell === null && authoritative);
  const unlistedDetail = useEnvironmentThread(
    shell === null ? threadRef.environmentId : null,
    shell === null ? threadRef.threadId : null,
  );
  const draftThreadExists = useComposerDraftStore(
    (store) => store.getDraftThreadByRef(threadRef) !== null,
  );
  const hidden = useAtomValue(environmentThreadShells.hiddenThreadKeysAtom).has(
    threadKey(threadRef),
  );
  // While a tag filter hides threads, one the list does not show could be a hidden one.
  const unjudged = useAnyEnvironmentHiding() && shell === null;
  const poppedOut = useThreadPopout(threadRef) !== undefined;
  const panel = useMainWindowPanel(threadRef);
  const gone =
    hidden ||
    resolveThreadRouteRenderState({
      bootstrapComplete: authoritative,
      serverThreadExists: shell !== null,
      serverThreadDeleted: shell?.deletedAt != null,
      unlistedThreadDetail: unlistedDetail,
      draftThreadExists,
    }) === "missing";

  // A deleted, archived or hidden thread, or one of another workspace, sends the window home.
  if (gone || verdict.kind === "refuse") return <Navigate to="/" replace />;
  if (verdict.kind === "wait" || unjudged) return <ThreadFrame />;
  if (poppedOut) {
    return (
      <SidebarInset className="h-dvh min-h-0">
        <PoppedOutThreadState threadRef={threadRef} />
      </SidebarInset>
    );
  }
  return (
    <ThreadFrame>
      <ChatView
        environmentId={threadRef.environmentId}
        threadId={threadRef.threadId}
        routeKind="server"
        embedded={panel}
      />
    </ThreadFrame>
  );
}

function DraftThread({ draftId }: { draftId: DraftId }) {
  const session = useComposerDraftStore((store) => store.getDraftSession(draftId));
  const sentAs = useComposerDraftStore((store) => store.getPromotedDraftRedirect(draftId));
  if (session) return <DraftChat draftId={draftId} session={session} />;
  if (sentAs) {
    return (
      <Navigate to="/$environmentId/$threadId" params={buildThreadRouteParams(sentAs)} replace />
    );
  }
  return <Navigate to="/" replace />;
}

function DraftChat({ draftId, session }: { draftId: DraftId; session: ScopedThreadRef }) {
  const verdict = useThreadWorkspaceVerdict({ kind: "draft", draftId }, useWorkspaceBinding());
  const hidden = useAtomValue(environmentThreadShells.hiddenThreadKeysAtom).has(threadKey(session));
  const panel = useMainWindowPanel(session);
  // No redirect: home opens a draft, so a refused one would send the window round and round.
  if (verdict.kind !== "show" || hidden) return <ThreadFrame />;
  return (
    <ThreadFrame>
      <ChatView
        draftId={draftId}
        environmentId={session.environmentId}
        threadId={session.threadId}
        routeKind="draft"
        embedded={panel}
      />
    </ThreadFrame>
  );
}
