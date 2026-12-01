# PRD-UI: Workspace tabs show Banneret workspaces

## Status

Pending approval. Not built.

## Current behaviour (the known gap)

- "Tabs show: Workspaces" gives each **project** a tab, not each workspace
  [apps/web/src/banneret/tabs/workspaceTabs.logic.ts:1-3] [apps/web/src/banneret/tabs/useProjectWorkspaces.ts:1-3].
- The setting's own text says "Workspaces gives each project a tab"
  [apps/web/src/banneret/tabs/TabsShowSetting.tsx:25].
- The tabs are built from the sidebar's project groups; the "No project" folders of every machine are one tab
  [apps/web/src/banneret/tabs/useProjectWorkspaces.ts:1-3] [apps/web/src/banneret/tabs/workspaceTabs.logic.ts:8-9].
- Each project tab remembers its last chat, can be pinned, dragged and closed (hidden); a sidebar list brings a
  closed tab back [apps/web/src/banneret/tabs/WorkspaceTabsBar.tsx:1-3]
  [apps/web/src/banneret/SidebarWorkspaceList.tsx:1-2].
- Selecting a project tab narrows the sidebar to that project's chats; it does not change the workspace switcher
  [apps/web/src/banneret/useWorkspaceScopedThreads.ts:1-2].
- The user docs describe the per-project meaning [docs/banneret/enterprise.md:276-289].

## Requirements

- **R1.** In Workspaces mode the bar shows one tab per Banneret workspace: **Personal** first, then every
  workspace the switcher lists, in the switcher's order [apps/web/src/banneret/WorkspaceSwitcher.tsx:118-133].
- **R2.** A tab's name is the workspace's name. Personal's tab reads "Personal". Long names follow the shared
  middle-cut rule of chat tabs [apps/web/src/banneret/tabs/tabTitle.logic.ts:1-56].
- **R3.** The active tab is the active workspace. Selecting a tab sets the active workspace exactly as the switcher
  does; choosing a workspace in the switcher selects its tab. There is one stored value, the active workspace id.
- **R4.** Selecting a tab scopes the sidebar (company rows, channel rows, thread list) and the company pages (Today,
  Needs you, Board, Map, Team, Feed, channels) to that workspace. This is today's switcher scope
  [apps/web/src/banneret/useEnterpriseFeed.ts:30-55] [apps/web/src/banneret/useWorkspaceScopedThreads.ts:1-2].
- **R5.** Each workspace tab remembers the last route shown in it (a chat or a company page with its filters).
  Selecting the tab returns there.
- **R6.** When the remembered chat is gone (deleted, archived, or its machine is not connected), selecting the tab
  opens the workspace's default instead: Today for a company that offers it, else the newest chat of that
  workspace, else a new draft. (Agent decision, pending approval for the order.)
- **R7.** Opening a thread that belongs to another workspace's project moves to that workspace's tab, as the
  switcher already does [apps/web/src/banneret/workspaces.logic.ts:164-178].
- **R8.** A workspace tab cannot be closed while the workspace exists. It leaves the bar when the workspace is
  deleted or left. (Agent decision, pending approval: the switcher already lists every workspace, so a hidden-tab state and the
  sidebar workspace list add nothing.)
- **R9.** Chats mode stays the default and behaves as today. Switching between the modes keeps the chat tabs and
  the chat in front [docs/banneret/enterprise.md:276, 289].
- **R10.** The per-project mode is removed: its store `banneret.tabs.workspaces.v1`, the sidebar workspace list
  and the project grouping code for tabs. A saved copy of the old shape is wiped, not migrated.
- **R11.** Below the tabs bar breakpoint (48 rem) the bar is not drawn and the switcher stays the way to change
  workspace [apps/web/src/banneret/tabs/tabsFrame.css:20].
- **R12.** The setting's description and `docs/banneret/enterprise.md` "The open tabs bar" say what R1–R9 say.

## Acceptance criteria

1. With Personal and two joined companies, Workspaces mode shows exactly three tabs: Personal, then the two
   companies in switcher order.
2. Clicking a company tab changes the switcher label to that company and shows its Today, Needs you, Board and
   Team rows in the sidebar; clicking Personal hides them.
3. Choosing a company in the switcher makes its tab active.
4. Open chat A in company 1, switch to Personal, open chat B, return to company 1: chat A is in front.
5. Archive chat A, then select company 1's tab: Today of company 1 opens.
6. Opening a thread link of company 2's project from Personal makes company 2's tab active.
7. There is no setting value, tab, or sidebar list that groups by project.
8. Switching Chats → Workspaces → Chats leaves the previous chat tabs and the front chat unchanged.
9. The layout cases for the tabs bar and the Tabs show setting pass at all six viewport sizes, with screenshots.
10. A mode-switch browser test covers criteria 2, 3, 4 and 8.

## Mechanism vs default

- Mechanism: a tabs mode that mirrors the active workspace.
- Default: Chats.

## Out of scope

- The Chats screen and pinned channel rows ([PRD-CHAT-pinned-sidebar-and-chats-screen](PRD-CHAT-pinned-sidebar-and-chats-screen.md)).
- Moving a thread between workspaces ([PRD-ORCH-move-thread-to](PRD-ORCH-move-thread-to.md)).

## Open points

- Whether a workspace tab shows a Needs-you count badge. This PRD adds none.

## Folds into

[map/ui-layout.md](../map/ui-layout.md) "Tabs show: Workspaces".

## Sources

[apps/web/src/banneret/tabs/workspaceTabs.logic.ts:1-80]
[apps/web/src/banneret/tabs/TabsShowSetting.tsx:16-47] [docs/banneret/enterprise.md:276-289]
