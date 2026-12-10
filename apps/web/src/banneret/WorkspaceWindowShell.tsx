// Banneret Hub: what a workspace window shows: the workspace's sidebar beside its threads and
// company pages. It is not the app shell. Tabs, the workspace switcher, the command palette and the
// dialogs stay in the main window, and so does every route this window does not draw.
import { Outlet, useParams, useRouter, useRouterState } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { lazy, Suspense, useEffect, useRef, useState } from "react";

import ThreadSidebar from "../components/Sidebar";
import type { SidebarRouteReveal } from "../components/sidebar/routeReveal";
import { SharedTooltipProvider } from "../components/ui/shared-tooltip";
import { Sidebar, SidebarInset, SidebarProvider } from "../components/ui/sidebar";
import { resolveThreadRouteTarget } from "../threadRoutes";
import { workspaceWindowDraws } from "./workspaceWindow.logic";
import { useBoundWorkspaceWindow } from "./workspaceWindowStore";

// Loaded with the first thread: it brings the chat with it.
const WorkspaceWindowThread = lazy(() => import("./WorkspaceWindowThread"));

export function WorkspaceWindowShell() {
  const gt = useGT();
  const [routeReveal] = useState<SidebarRouteReveal>(() => ({
    observedKey: null,
    pendingKey: null,
  }));
  return (
    <SharedTooltipProvider>
      <SidebarProvider className="h-dvh! min-h-0!">
        <Sidebar collapsible="none" role="navigation" aria-label={gt`Threads`}>
          <ThreadSidebar routeReveal={routeReveal} />
        </Sidebar>
        <WorkspaceWindowContent />
      </SidebarProvider>
    </SharedTooltipProvider>
  );
}

function WorkspaceWindowContent() {
  const router = useRouter();
  const mainRouter = useBoundWorkspaceWindow()?.mainRouter;
  const routeId = useRouterState({ select: (state) => state.matches.at(-1)?.routeId });
  // Null while a navigation loads, when the matches still name the page being left.
  const href = useRouterState({
    select: (state) => (state.isLoading ? null : state.location.href),
  });
  const target = resolveThreadRouteTarget(useParams({ strict: false }));
  const drawn = routeId !== undefined && workspaceWindowDraws(routeId);
  const lastDrawn = useRef("/");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands a page this window does not draw to the main window, and returns to the page before it
  useEffect(() => {
    if (href === null || routeId === undefined) return;
    if (drawn) {
      lastDrawn.current = href;
      return;
    }
    void window.desktopBridge?.revealWindow();
    mainRouter?.history.push(href);
    router.history.replace(lastDrawn.current);
  }, [drawn, href, mainRouter, routeId, router]);

  if (!drawn) return <SidebarInset className="h-dvh min-h-0" />;
  if (target === null) return <Outlet />;
  return (
    <Suspense fallback={<SidebarInset className="h-dvh min-h-0" />}>
      <WorkspaceWindowThread
        key={target.kind === "server" ? target.threadRef.threadId : target.draftId}
        target={target}
      />
    </Suspense>
  );
}
