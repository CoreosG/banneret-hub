// Banneret Hub: a whole workspace in its own window (desktop, off by default). Like a thread
// pop-out, the window is an empty document this page draws into, so it shares this page's
// connections, drafts and thread state. It differs in having its own router.
import type { AnyRouter } from "@tanstack/react-router";
import { create } from "zustand";

import { isElectron } from "../env";
import {
  createPopoutContainer,
  makeNodesWithThisDocument,
  mirrorDocumentStyles,
  otherDrawnWindows,
  stylesLoaded,
} from "../threadPopoutStore";
import { WORKSPACE_WINDOWS_FLAG_KEY, workspaceWindowsOffered } from "./workspaceWindow.logic";
import type { ActiveWorkspaceId } from "./workspaces.logic";
import { useWorkspaceBinding } from "./workspaceScope";

export interface WorkspaceWindow {
  /** The one workspace this window shows; null is Default. */
  readonly workspaceId: ActiveWorkspaceId;
  /** The window's name, which is how the desktop app finds it. */
  readonly name: string;
  readonly window: Window;
  /** Where React draws the window. */
  readonly app: HTMLElement;
  /** Where its menus, popovers, tooltips and dialogs mount. */
  readonly popups: HTMLElement;
  /** The main window's router, for the pages this window hands over. */
  readonly mainRouter: AnyRouter;
  readonly stopMirroringStyles: () => void;
}

export const useWorkspaceWindows = create<{ readonly windows: ReadonlyArray<WorkspaceWindow> }>(
  () => ({ windows: [] }),
);

/** The workspace window this is drawn in; undefined in the main window. */
export function useBoundWorkspaceWindow(): WorkspaceWindow | undefined {
  const binding = useWorkspaceBinding();
  return useWorkspaceWindows((state) =>
    state.windows.find((entry) => entry.workspaceId === binding),
  );
}

export function readWorkspaceWindowsOffered(workspaces: number): boolean {
  let flag: string | null = null;
  try {
    flag = localStorage.getItem(WORKSPACE_WINDOWS_FLAG_KEY);
  } catch {
    // Without storage the flag stays off.
  }
  return workspaceWindowsOffered({ desktop: isElectron, flag, workspaces });
}

const findWindow = (workspaceId: ActiveWorkspaceId) =>
  useWorkspaceWindows.getState().windows.find((entry) => entry.workspaceId === workspaceId);

// `window.open` reuses a window that has the same name, so each one gets a fresh name.
let openedWindows = 0;
const opening = new Set<ActiveWorkspaceId>();

/** Opens the workspace in its own window, or raises the one it already has. */
export async function openWorkspaceWindow(
  workspaceId: ActiveWorkspaceId,
  mainRouter: AnyRouter,
): Promise<void> {
  const existing = findWindow(workspaceId);
  if (existing) {
    void window.desktopBridge?.revealThreadPopout(existing.name);
    return;
  }
  if (opening.has(workspaceId)) return;
  opening.add(workspaceId);
  try {
    openedWindows += 1;
    const name = `banneret-workspace-window:${openedWindows}`;
    // The desktop app lets this page open an empty window under a name it announced.
    await window.desktopBridge?.allowThreadPopout(name);
    const child = window.open("about:blank", name, "popup");
    if (child === null) return;
    makeNodesWithThisDocument(child.document);
    const stopMirroringStyles = mirrorDocumentStyles(child.document);
    // A window closed while its styles load never reports them as loaded.
    const closed = new Promise<"closed">((resolve) => {
      child.addEventListener("pagehide", () => resolve("closed"), { once: true });
    });
    const loaded = await Promise.race([stylesLoaded(child.document), closed]);
    if (loaded === "closed" || child.closed) {
      stopMirroringStyles();
      return;
    }
    const entry: WorkspaceWindow = {
      workspaceId,
      name,
      window: child,
      app: createPopoutContainer(child.document),
      popups: createPopoutContainer(child.document),
      mainRouter,
      stopMirroringStyles,
    };
    child.addEventListener("pagehide", () => closeWorkspaceWindow(workspaceId));
    otherDrawnWindows.add(child);
    useWorkspaceWindows.setState((state) => ({ windows: [...state.windows, entry] }));
  } finally {
    opening.delete(workspaceId);
  }
}

export function closeWorkspaceWindow(workspaceId: ActiveWorkspaceId): void {
  const entry = findWindow(workspaceId);
  if (!entry) return;
  useWorkspaceWindows.setState((state) => ({
    windows: state.windows.filter((other) => other !== entry),
  }));
  otherDrawnWindows.delete(entry.window);
  entry.stopMirroringStyles();
  entry.window.close();
}
