// Banneret Hub: the "Tabs show" setting and each workspace tab's last route, saved on this device
// under their own localStorage key. Nothing saved means Chats. A saved copy of another shape is
// wiped. The state table is in workspaceTabs.logic.ts.
import { create } from "zustand";

import type { ActiveWorkspaceId } from "../workspaces.logic";
import {
  EMPTY_WORKSPACE_TABS,
  parseWorkspaceTabs,
  rememberRoute,
  RETIRED_WORKSPACE_TABS_STORAGE_KEY,
  WORKSPACE_TABS_STORAGE_KEY,
  type TabsMode,
  type WorkspaceRoute,
  type WorkspaceTabsState,
} from "./workspaceTabs.logic";

interface WorkspaceTabsStore extends WorkspaceTabsState {
  // The click on a tab still being carried out. A later click takes it over, and it clears when
  // that one ends, so also on a restart (memory only). While set, no route is recorded: the old
  // one is still on screen under the new workspace.
  readonly selecting: number | null;
}

function readSaved(): WorkspaceTabsState {
  try {
    localStorage.removeItem(RETIRED_WORKSPACE_TABS_STORAGE_KEY);
    const raw = localStorage.getItem(WORKSPACE_TABS_STORAGE_KEY);
    const parsed = parseWorkspaceTabs(raw);
    if (parsed === null && raw !== null) localStorage.removeItem(WORKSPACE_TABS_STORAGE_KEY);
    return parsed ?? EMPTY_WORKSPACE_TABS;
  } catch {
    return EMPTY_WORKSPACE_TABS;
  }
}

export const useWorkspaceTabsStore = create<WorkspaceTabsStore>(() => ({
  ...readSaved(),
  selecting: null,
}));

function update(change: (state: WorkspaceTabsState) => WorkspaceTabsState) {
  const current = useWorkspaceTabsStore.getState();
  const next = change(current);
  if (next === current) return;
  useWorkspaceTabsStore.setState(next);
  try {
    const { mode, lastRoutes } = next;
    localStorage.setItem(WORKSPACE_TABS_STORAGE_KEY, JSON.stringify({ mode, lastRoutes }));
  } catch {
    // Private windows keep working, just without remembering.
  }
}

export const setSavedTabsMode = (mode: TabsMode) =>
  update((state) => (state.mode === mode ? state : { ...state, mode }));

export const remember = (id: ActiveWorkspaceId, route: WorkspaceRoute) =>
  update((state) => rememberRoute(state, id, route));

let selections = 0;

/** Takes over from any earlier selection. */
export function beginSelection(): number {
  const selection = ++selections;
  useWorkspaceTabsStore.setState({ selecting: selection });
  return selection;
}

export const isLatestSelection = (selection: number) =>
  useWorkspaceTabsStore.getState().selecting === selection;

export function endSelection(selection: number) {
  if (isLatestSelection(selection)) useWorkspaceTabsStore.setState({ selecting: null });
}

/**
 * Runs `focus` once the page takes input: it is inert while a tab click is being answered, and the
 * chat that click opens mounts inside that wait. Returns a cancel.
 */
export function afterTabSelection(focus: () => void): () => void {
  if (useWorkspaceTabsStore.getState().selecting === null) {
    focus();
    return () => {};
  }
  let frame: number | undefined;
  const stop = useWorkspaceTabsStore.subscribe((state) => {
    if (state.selecting !== null) return;
    stop();
    // A frame for React to take `inert` off.
    frame = window.requestAnimationFrame(focus);
  });
  return () => {
    stop();
    if (frame !== undefined) window.cancelAnimationFrame(frame);
  };
}

/** Tests only: start over from what localStorage holds now. */
export function __reloadWorkspaceTabsForTests() {
  useWorkspaceTabsStore.setState({ ...readSaved(), selecting: null }, true);
}
