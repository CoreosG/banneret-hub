// Banneret Hub: "Tabs show: Workspaces", one tab per Banneret workspace, as pure functions over one
// saved object. The tabs are not stored: the list is the switcher's and the selected tab is the
// active workspace (`banneret:active-workspace`). Each field below says what sets and resets it.
import type { BanneretWorkspace } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import type { ActiveWorkspaceId } from "../workspaces.logic";

export const WORKSPACE_TABS_STORAGE_KEY = "banneret.tabs.workspaces.v2";

/** The previous release's one-tab-per-project state. It is removed unread. */
export const RETIRED_WORKSPACE_TABS_STORAGE_KEY = "banneret.tabs.workspaces.v1";

/** The pages that show the active company. Their search keeps their filters. */
const COMPANY_PATHS = new Set([
  "/today",
  "/needs",
  "/board",
  "/map",
  "/feed",
  "/team",
  "/personas",
  "/pool",
  "/offer-machine",
  "/chats",
]);

/** A company page, a channel or a linked thread: what only a company workspace remembers. */
export const isCompanyPath = (pathname: string) =>
  COMPANY_PATHS.has(pathname) ||
  pathname.startsWith("/channels/") ||
  pathname.startsWith("/linked/");

const WorkspaceRoute = Schema.Struct({
  href: Schema.String,
  /** The thread of a server thread or a draft; null for a page. */
  threadRef: Schema.NullOr(
    Schema.Struct({ environmentId: Schema.String, threadId: Schema.String }),
  ),
});
export type WorkspaceRoute = typeof WorkspaceRoute.Type;

// Both survive a restart; only a saved copy of another shape resets them, to Chats and no routes.
const WorkspaceTabsState = Schema.Struct({
  // Changed only by the "Tabs show" setting.
  mode: Schema.Literals(["chats", "workspaces"]),
  // By `tabKey`: the chat or company page shown last, set by WorkspaceTabsFollower when one comes
  // up (a switch of workspace alone saves nothing) and replaced by the next one. A deleted
  // workspace's stays unused, since a company joined again gets the same id. It is checked when
  // its tab is clicked, never before.
  lastRoutes: Schema.Record(Schema.String, WorkspaceRoute),
});
export type WorkspaceTabsState = typeof WorkspaceTabsState.Type;
export type TabsMode = WorkspaceTabsState["mode"];

export const EMPTY_WORKSPACE_TABS: WorkspaceTabsState = { mode: "chats", lastRoutes: {} };

const PERSONAL_NAME = "Personal";

export interface WorkspaceTab {
  /** Stable per workspace; Personal, which has no id, is the empty string. */
  readonly key: string;
  readonly id: ActiveWorkspaceId;
  readonly name: string;
}

export const tabKeyOf = (id: ActiveWorkspaceId) => id ?? "";

/** Personal first, then the workspaces in the order the switcher lists them. */
export function workspaceTabs(workspaces: ReadonlyArray<BanneretWorkspace>): WorkspaceTab[] {
  return [
    { key: tabKeyOf(null), id: null, name: PERSONAL_NAME },
    ...workspaces.map(({ id, name }) => ({ key: tabKeyOf(id), id, name })),
  ];
}

/** `route` is the one shown last in this workspace. */
export function rememberRoute(
  state: WorkspaceTabsState,
  id: ActiveWorkspaceId,
  route: WorkspaceRoute,
): WorkspaceTabsState {
  const key = tabKeyOf(id);
  const saved = state.lastRoutes[key];
  if (
    saved?.href === route.href &&
    saved.threadRef?.environmentId === route.threadRef?.environmentId &&
    saved.threadRef?.threadId === route.threadRef?.threadId
  ) {
    return state;
  }
  return { ...state, lastRoutes: { ...state.lastRoutes, [key]: route } };
}

const decodeState = Schema.decodeUnknownOption(Schema.fromJsonString(WorkspaceTabsState));

/** The saved object, or null when it is missing or of another shape (the caller wipes it). */
export function parseWorkspaceTabs(raw: string | null): WorkspaceTabsState | null {
  if (raw === null) return null;
  const decoded = decodeState(raw);
  return decoded._tag === "None" ? null : decoded.value;
}
