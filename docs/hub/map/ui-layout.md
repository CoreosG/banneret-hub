# UI shell, navigation and layout rules

**Status:** Approved · 2026-12-01

> Reflects fork `dc78f29f` (0.1.1307) and relay `1b83753c`. Map = shipped and approved.
>
> The sections "Workspace switcher" and "Tabs show: Workspaces" cite fork `3435387e59`.

## What it is

Banneret Hub keeps T3 Code's look: its components, colours, type and spacing. The fork adds a few places to T3's
shell, each through one seam, so upstream files change as little as possible.

This page describes:

- the shell: the sidebar, the open-tabs bar above every page, the page area and the right panel;
- what the fork adds to each: the workspace switcher, the company rows, workspace tabs, the company search, the
  palette items, settings search entries and right-panel surfaces;
- the layout rules the fork already enforces with lint and tests, including the six-size viewport matrix.

The [UX guide](../../banneret/ux-guide.md) holds the contributor rules for placement, density, scaling, empty
states and copy.

## Parts

| Part                                                                                                | Where                                                                                                  | Seam in T3 code                                                                                                                 | Source                                                                                                                               |
| --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Workspace switcher (the sidebar brand mark)                                                         | web `banneret/WorkspaceSwitcher.tsx`                                                                   | `components/sidebar/SidebarChrome.tsx` wraps the brand in it                                                                    | [apps/web/src/components/sidebar/SidebarChrome.tsx:6, 175-177]                                                                       |
| Company rows, All chats and pinned chats in the sidebar                                             | web `banneret/EnterpriseSidebarRows.tsx`, `banneret/CompanyGroup.tsx`, `banneret/chat/ChannelRows.tsx` | `components/Sidebar.tsx` imports `banneret/sidebarSeams` once                                                                   | [apps/web/src/components/Sidebar.tsx:292, 3093] [apps/web/src/banneret/sidebarSeams.ts:1-8]                                          |
| Sidebar thread scope                                                                                | web `banneret/useWorkspaceScopedThreads.ts`                                                            | same seam                                                                                                                       | [apps/web/src/components/Sidebar.tsx:515, 1132, 1211]                                                                                |
| Thread menu items (Move to…, the Orchestrator submenu), the Move to… picker and the question dialog | web `banneret/threadMenu.ts`, `banneret/ThreadMoveHost.tsx`, `banneret/ThreadMovePicker.tsx`           | the sidebar menu, `hooks/useThreadActionMenu.ts` (chat header and command palette) and `BanneretDialogs` each call one function | [apps/web/src/components/Sidebar.tsx:2725] [apps/web/src/hooks/useThreadActionMenu.ts:372] [apps/web/src/banneret/sidebarSeams.ts:3] |
| Open-tabs bar                                                                                       | web `banneret/tabs/**`                                                                                 | root route renders `TabsFrame` in place of its outlet                                                                           | [apps/web/src/routes/__root.tsx:67, 225]                                                                                             |
| Workspace, Task, search and Pause hosts                                                             | web `banneret/WorkspacesHost.tsx`                                                                      | mounted once by `BanneretDialogs`                                                                                               | [apps/web/src/banneret/WorkspacesHost.tsx:116-128] [apps/web/src/banneret/BanneretDialogs.tsx:10]                                    |
| Command palette items                                                                               | web `banneret/workspacePaletteItems.tsx`, `workspacePaletteThreads.tsx`                                | `components/CommandPalette.tsx`                                                                                                 | [apps/web/src/components/CommandPalette.tsx:271-272]                                                                                 |
| Settings search entries                                                                             | web `banneret/settingsSearch.ts`                                                                       | `components/settings/settingsSearch.ts`                                                                                         | [apps/web/src/components/settings/settingsSearch.ts:1]                                                                               |
| "Tabs show" setting                                                                                 | web `banneret/tabs/TabsShowSetting.tsx`                                                                | `AppearanceSettingsPanel.tsx`                                                                                                   | [apps/web/src/components/settings/AppearanceSettingsPanel.tsx:41]                                                                    |
| Right panel surfaces Ports and Task                                                                 | web `banneret/rightPanelSurfaces.tsx`, `rightPanelContent.tsx`                                         | `components/RightPanelTabs.tsx`                                                                                                 | [apps/web/src/components/RightPanelTabs.tsx:73, 410, 622, 726]                                                                       |
| Company page routes                                                                                 | web `routes/_chat.{today,needs,feed,team,chats}.tsx` and others                                        | one route file per page                                                                                                         | [apps/web/src/routes/_chat.today.tsx:3]                                                                                              |
| Fork UI kit (page header, section, quiet line, tiles, pills, legend, tokens)                        | web `banneret/ui/**`                                                                                   | none                                                                                                                            | [apps/web/src/banneret/ui/tokens.ts:1-56]                                                                                            |
| Viewport matrix helper                                                                              | web `banneret/test/viewports.ts`                                                                       | browser tests                                                                                                                   | [apps/web/src/banneret/test/viewports.ts:1-30]                                                                                       |

## Behaviour

### Workspace feature switches

**Settings → Banneret** picks a workspace and lists its feature switches. Default is separate from
company workspaces. The app theme applies to the whole page. The underlying choices belong to
[the local service](workspaces-and-enrolment.md#feature-choices).

| Switch        | When off                                                                                                                                                                                           |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Orchestrators | The setup card, role menus, markers, palette actions and sidebar row are hidden. Existing orchestrator chats remain ordinary threads. Automatic routing and orchestrator-dependent hand-offs wait. |
| Pause         | Pause actions and status polling stop. Existing pauses stay in force and can be cleared from the Pause section in Settings.                                                                        |
| Team office   | Team is hidden. Office snapshot reads and room requests stop. Chat and roles can still use the team directory.                                                                                     |
| Today         | Today is hidden and its refreshes stop. Default shows a relay dependency because the Today view comes from an enrolled relay.                                                                      |
| Pinned chats  | The pinned chat rows, pin suggestions, and pin actions are hidden. Ordinary chats and saved pins are retained.                                                                                     |

| Memory | Private notes, memory review, reminders and copies are unavailable. The agent-access opt-in and saved notes remain. Memory review in Default requires Orchestrators. Skills can still be browsed when Skills is on. |
| Agent setup sync | The row links to [the selected machine’s setup sync settings](skills-and-instructions.md#agent-setup-sync). |
| Tasks and leases | Task panels and claim actions are hidden. The service refuses new task operations and leaves existing claims to the tracker. Separate Boards and Maps choices control those pages and background snapshot reads. |
| Asks | Ask creation, consent actions and new automatic answer turns stop. Review requests also require Asks. The local answer monitor continues to enforce token, time and expiry limits on recorded runs. |
| Provider integrations | Hub-managed company source sign-ins and new provider calls stop, including posting review results or chat messages to the tracker. Calls already dispatched may finish. An external task source also requires Plugins. |
| More | Team chat, workspace tabs, thread transfer, worktree housekeeping, company search, Ports and file transfer are unavailable together. Their individual choices return when More is on. |

Finer switches are collapsed on entry. The Workspace selector stays visible. Boards and Maps are grouped
under Tasks and leases, and each can stay on when task actions are off. Hand-offs require Team chat and Tasks
and leases. Automatic hand-off acceptance also requires Asks. Pinned chats and Asks require Team chat.

Needs you, Feed and Health each have a separate switch under Today. Team office groups Shared machines and
Usage display. Memory groups Skills and Knowledge search. Provider integrations groups Plugins. These
groups locate their controls in Settings and leave each child independent unless its feature has a prerequisite.
Workspace tabs falls back to Chats mode, and preserves the appearance choice.

A company lock fixes the switch at the company's value and disables editing. The row says
**Locked by your company**. If a prerequisite is unavailable, the row also shows the reason, including
when the company has locked the prerequisite off. The feature stays unavailable until its prerequisites
are met. When the lock is removed, Settings shows the saved choice or the default.

Direct links to hidden company pages give the off reason and point back to Settings. Reopening a
workspace tab whose previous page is off uses the workspace's usual landing view. Saved off choices
hide Today and Team even while the relay's capabilities are loading.

The Manage memory picker resets when an Orchestrators choice changes. It offers only company
designations whose workspace has Orchestrators on. Local and peer MCP thread lists omit the project
orchestrator marker for disabled workspaces. The built-in MCP endpoint notifies clients listening
for tool-list changes when a workspace choice changes, including in Default and named Solo
workspaces. The built-in endpoint hides workspace-scoped tools and resources when it cannot look up the
workspace. A plugin proxy notifies its listening connections when switches that affect discovery change.
It checks the source capability at discovery, resource access, tool dispatch and approval replay.

Needs you pages and Today filter items by their source switches, including cached pages and agent
reads. The combined relay count is hidden while a source is off, and chat notifications follow the
source of the message. Held chat deliveries retain their source, identity and expiry and are checked
again before dispatch. The ten-second Team chat reconciliation runs only while Team chat is on.
The local answer monitor continues to scan every second and resumes scanning after a database error.

File transfer checks path ownership and availability when it signs a URL and again when the URL is
used. The server verifies the token and checks its workspace and path against current ownership, path
containment and feature settings. The upload or download request can use the URL without a session.
Directory downloads, moves and deletes check descendants as well. A directory move also checks
where those descendants would land. The desktop app logs a terminal download interruption.

**Agent decision.** A disabled or ambiguous descendant workspace blocks the entire recursive operation
with `feature_unavailable`. This preserves complete archives and leaves the directory intact on refusal.

Ports and worktree disk usage summarize the machine. A scoped read checks the choice and policy for
its workspace. An omitted or null scope checks the Default choice.
Company pages wait for the machine's first feature settings snapshot before mounting their content.
External board listing requires Boards, Provider integrations and Plugins. External claim operations
require Tasks and leases, Provider integrations and Plugins.

The Pause row in Settings shows why admission is waiting and offers a status retry. It reads
status again on reconnect and refreshes the selected company's status after a local resume.
Company office room and agent-page requests fail with `feature_unavailable` while Team office is off.
The hand-off scheduler waits without a timer while Orchestrators is off and starts one five-second
reconciliation loop per relay when the switch is on.

### Thread and draft

- A No project draft asks **What should we work on?** and hides **or start without a project**.
  [apps/web/src/banneret/DraftHeroHeadline.tsx] [apps/web/src/components/chat/DraftHeroHeadline.tsx]
- Return on an incomplete required question explains that an answer is needed. A send held while
  the environment, provider catalog, or access is loading shows the reason and offers **Cancel**.
  [Sending while a connection or provider loads](providers.md#sending-while-a-connection-or-provider-loads)
- The composer keeps a count of pending exact-call approvals and memory proposals as the person
  scrolls. **Review** opens the cards with their decision controls. A proposal from another thread
  shows **From <thread title>**.
- A resolved exact-call approval or memory proposal appears after the last visible row from its
  originating turn in the same thread. History must contain that turn for the card to appear.
  [apps/web/src/banneret/ThreadCards.tsx] [apps/web/src/banneret/timelineCards.ts]
- New-thread actions name their destination. The sidebar's **No project** folder opens a draft in its
  current scratch home, including when the viewed thread lives in an older scratch folder. An ordinary
  project named **No project** has a distinct label in new-thread actions.
- The conversation gutter hides the minimap when all turns fit in view, when Memory covers the
  conversation, or while an approval card is open. [apps/web/src/banneret/chat/chat.css]

### Shell

- **Sidebar, top to bottom:** the switcher (brand mark), then in an Enterprise workspace the Orchestrator row and
  the **Company** group (the company rows, All chats and the pinned chats, see [chat.md](chat.md)), then T3's
  project and thread list [apps/web/src/banneret/EnterpriseSidebarRows.tsx]. The company group gives up height only through
  the pinned list, which scrolls. The thread list keeps at least 9.5 rem, four one-line rows, whatever the company
  rows and pins want; a window too short for that scrolls the company group instead
  [apps/web/src/banneret/chat/chat.css:240-244].
- **Default:** One row sits above its projects, the main orchestrator
  [apps/web/src/banneret/PersonalRows.tsx]; a named Solo workspace shows none.
- **Orchestrator row:** reads **Orchestrator** with its own icon, a light accent and a divider below it; the
  thread's title is in its tooltip and its status (Working, Waiting or Needs you) at its end. The sidebar's thread
  list leaves the main orchestrator out while this row shows it [apps/web/src/banneret/MainOrchestratorRow.tsx]
  [apps/web/src/banneret/sidebarOrchestrators.ts]. _Agent decision:_ a project orchestrator stays listed once,
  in its project's threads, because the project header has no fork seam for a row. Basis: line budget.
- **Company rows, in order:** Orchestrator (not for outside collaborators; it reads **Set up orchestrator**,
  quiet, after "Not now" or "I don't want one"), then under the **Company** header: Today, Needs you with the same
  count as Today, Board, Map, Feed, Pool, Offer a machine (`relay.admin` plus maintain scope), Team, Personas, All
  chats and the pinned chats. Each row shows only when the relay offers its section. Board, Map and Feed reopen with
  the filters last set in this window [apps/web/src/banneret/EnterpriseSidebarRows.tsx].
- **Company group:** the **Company** header opens and closes the rows under it; Orchestrator stays above it. It
  starts open, and each workspace remembers its state on this device. A closed header carries one mark: the amber
  Needs you count, else a green dot for unread chat. A closed group still lists the row of the page you are on. It
  also keeps the offline, load error and "owned elsewhere" lines, and drops "Loading…" and the pin hint.
  [apps/web/src/banneret/CompanyGroup.tsx] [apps/web/src/banneret/companyGroup.logic.ts]
  [apps/web/src/banneret/companyGroupStore.ts]
- **Keep new items visible when collapsed** (Settings → General → Sidebar, off by default, saved on this device,
  shown only on a machine in a company): a closed group also lists every row with a mark (Needs you with a count,
  All chats or a pinned chat with a dot), and the header carries no mark.
  [apps/web/src/banneret/CompanyGroupSetting.tsx]
- _Agent decision, pending review:_ T3's setting that hides unused navigation entries (**Navigation entries**) does
  not cover the company rows. A workspace's own feature switches decide which of them show, and closing the group is
  how a person tucks them away. Basis: the upstream sync plan keeps the company rows outside that hide list.
- **Sidebar thread list:** each workspace shows its own project and No project threads. Each machine with No project
  threads has one **No project · <machine>** heading, named with the machine's label and never a folder path. This
  machine's heading comes first, the others follow by name, and a machine with no such threads has none unless the
  eye below is on. All of a machine's scratch roots share its heading [apps/web/src/banneret/useWorkspaceScopedThreads.ts]
  [apps/web/src/banneret/sidebarProjectSnapshots.ts] [apps/web/src/banneret/sidebarSort.ts].
- **Owner decision 2026-12-11: the sidebar hides projects with no active threads until the eye is on.** In the
  project folder view, a project or **No project** heading whose threads are all settled, or that has none, has
  no folder. The eye in the sidebar header, **Show projects with no active threads**, shows every one of both
  kinds, and is remembered for each workspace on this device. A project whose ownership is unclear always shows.
  Hiding changes the folder list only: search, the project picker and its menus, and agent tools still list the
  project [apps/web/src/banneret/sidebarQuietProjects.tsx].
- _Agent decision, pending review:_ a project also keeps its folder while the sidebar is filtered to it, while
  its orchestrator is active, or while one of its threads is pinned or snoozed. A pinned project with nothing
  active hides like any other.
- **Owner decision 2026-12-11: a project can be archived or removed from its menu, and archived means out of the
  sidebar.** Right-clicking a project folder offers **Archive project** and **Remove project…**. Archiving keeps
  the project's threads and files and takes the project out of the sidebar, eye on or off, and out of the
  pickers. Removing deletes the project entry and its threads after a confirm that says files on disk are not
  touched. Both are the actions in Project settings
  [apps/web/src/banneret/projectLifecycle.ts] [apps/web/src/hooks/useRemoveProject.ts].
- **Owner decision 2026-12-11: adding an archived project's folder or repository again asks first.** **Bring back
  <project>?** restores it with its threads; **Start fresh** makes a new project and leaves the old one archived.
  Agents pass `restoreArchived` to `t3_project_create`, and `project add` takes `--restore-archived` or
  `--no-restore-archived`. Without a choice nothing changes, and the answer names the archived project
  [apps/web/src/banneret/archivedProjectChoice.ts] [apps/server/src/mcp/toolkits/project/handlers.ts]
  [apps/server/src/cli/project.ts].
- _Agent decision, pending review:_ an archived project's threads leave every sidebar list, sidebar search
  included. There is no "archived" filter; Settings → Projects is where a project is unarchived.
- _Agent decision, pending review:_ **No project** has neither menu item, and **Archive project** shows only
  where the project's machine supports it and the person may operate it.
- _Agent decision, pending review:_ closing the question does nothing. After **Start fresh** on the same folder,
  the old project is not listed, and cannot be unarchived, while the new one is open on that folder.
- _Agent decision, pending review:_ a repository matches when it is cloned again from the app. Adding another
  local folder of it, or `t3_project_clone`, makes a project without asking. A linked machine's agent may not
  choose either answer. The phone apps still bring an archived project back without asking.
- **A delegated agent has no sidebar row of its own** (asked for from QA, 2026-12-11). Subagents, and tasks a linked
  machine runs for a listed thread, show under that thread: its **Subagents** tab lists them and opens one. Threads
  started with `t3_thread_launch` or `create_threads` are top-level and keep their rows. The sidebar's search,
  the thread tools and links find every agent. Nothing is deleted or archived
  [packages/client-runtime/src/state/threadShell.ts] [apps/web/src/banneret/sidebarOrphans.ts].
- Above the composer, the parent's chat has a one-line **Subagents** strip that counts its agents by status and
  opens onto the same list as the tab [apps/web/src/components/chat/ThreadSubagentsPanel.tsx].
- _Agent decision, pending review:_ the parent's row shows **Approval** or **Input** when an agent under it waits
  for the person, and otherwise **N stuck** for agents that failed or were interrupted in the last day and are not
  settled. Grandchildren and tasks on a linked machine count on the top-level thread. The parent's own approval,
  question, guest request, usage limit or failure shows instead [apps/web/src/banneret/stuckSubagents.ts].
- An agent whose parent was deleted or archived, or sits on a machine that is not linked, has no row; search
  finds it. _Agent decision, pending review:_ those that wait for the person, or failed or have a stuck agent
  under them and are not settled, are gathered under one **Needs you (subagents)** row above the thread list
  [apps/web/src/banneret/sidebarOrphans.ts] [apps/web/src/banneret/OrphanSubagentsRow.tsx].
- **New thread picker** (Ctrl+Shift+O, the palette's New thread in…): lists the same workspace's projects as the
  sidebar, through the same filter. It has one **No project · <machine>** row for each machine that offers a No project
  home, with the same names as the sidebar headings. The row the shortcut starts comes first, then the other machines,
  pinned ones first and each part by name [apps/web/src/banneret/paletteProjects.ts] [apps/web/src/banneret/newThreadPickerRows.ts].
  Rows show the active workspace's name in place of a folder path; the flat list adds the machine.
  **Group by machine** is a switch in the picker's footer, shown only while another machine is linked (added to
  this app, or known only through this machine's links, whether it answers or not), off by
  default and remembered per person on this device; Alt+G toggles it while the picker is open. When on, the list
  has one group per machine, pinned machines first (T3's pin, kept on this device). Among the pinned, and again
  among the rest, the order is this machine, then machines that answer by name, then machines not heard from. Each
  group starts with its No project row. A machine not heard from has one quiet line ("Not heard from for 2
  hours") and no rows; a search hides it. Its second line says its projects show again on reconnect, or, for a
  machine known only through a link, "Linked through <machine>; not answering". Ctrl 1–9 number the project rows in the order shown, across groups,
  and skip No project rows [apps/web/src/banneret/newThreadPickerGrouping.tsx].
  A machine that is often offline is expected to be silent, by T3's rule: its server reports it is not always on,
  this app is still connecting to it, and another machine is connected or connecting. The grouped list then leaves
  it out, with no line [packages/client-runtime/src/state/workspace.ts].
  _Agent decisions:_ group headers are text (the machine's name), without the machine icon the mockup drew,
  because the palette's group label is plain text; "not heard from for" counts from when this window first saw
  the machine silent, since the Hub keeps no earlier time. Basis: no upstream edit fits the line budget, and no
  disconnect time reaches the client. A machine known only through a link is not heard from when its link does
  not answer; the palette lists links for that only while grouping is switched on, and reuses the answer for
  30 seconds, because listing asks every linked machine [apps/web/src/banneret/pickerLinkHealth.ts].
- **Agent decision: what counts as No project.** The server decides; clients read only its flags. No project is
  the machine's current scratch home, or a folder that is exactly one of the account's earlier scratch roots:
  `scratch` in T3 Code's data folder or in the Hub's default data folder (`~/.t3/scratch`, `~/.banneret/scratch`),
  compared without a trailing separator and without case on Windows and macOS. A folder is never No project by a
  path suffix, nor when it has a repository identity or a workspace claims it on that machine. Any other folder the
  user titled "No project" shows as **No project (project)**. Launches and the Move menu accept every flagged root,
  so a thread in an earlier root can move into the home. Basis: a company repository checked out at a path ending
  in `.t3/scratch` must stay in its workspace [apps/server/src/banneret/projectShellViews.ts]
  [apps/server/src/banneret/scratchCreation.ts] [apps/web/src/banneret/workspaces.logic.ts].
- **No project chat titles** are generated without a project name, in an empty folder named
  `workspace`. If a generated title echoes the `No project:` picker label or that folder's name as a
  `workspace:` label, at the start or after the person's own short label, the server removes it.
  The `workspace:` label is removed from a project thread's title too, because Claude writes every title in a
  folder of that name. Real project names and labels the person wrote are preserved
  [apps/server/src/banneret/scratchTitleGeneration.ts] [apps/server/src/textGeneration/ClaudeTextGeneration.ts].

- **Tabs bar:** above every page, inside the area right of the sidebar; it is the window title bar on desktop
  [apps/web/src/banneret/tabs/tabsFrame.css:1-10, 20-38]. Below 48 rem (768 px), when hidden, and on `/welcome` it is
  not drawn and the page lays out as in T3 (below 48 rem the switcher moves into the page header; see Workspace
  switcher) [apps/web/src/banneret/tabs/tabsFrame.css:8-17]
  [apps/web/src/banneret/tabs/TabsFrame.tsx:23]. Hiding it never remounts the page
  [apps/web/src/banneret/tabs/TabsFrame.tsx:1-3].
- **Window title:** follows the open thread and its project. An unsent draft is titled **New thread**
  [apps/web/src/appInit.tsx].
- **Notifications:** top-right notifications clear the header and the docked Thread details card
  [apps/web/src/banneret/tabs/tabsFrame.css].
- **Agent decision, pending approval.** The first click on an unfocused macOS main window focuses it.
  The window uses focus-only clicks while destructive actions such as role and message deletion can
  execute with one click. Revisit click-through once every destructive action requires confirmation.
  [apps/desktop/src/window/DesktopWindow.ts]
- **Page area:** every company page is `h-dvh` with `overflow-hidden`; only its inner region scrolls
  [apps/web/src/banneret/TodayRows.tsx:73, 87] [apps/web/src/banneret/TeamFrame.tsx:10-38].
- **Right panel:** T3's tabbed panel. The fork adds three surfaces: **Ports**, **Task** (one task with its
  thread) and **Person** (a colleague, opened from Team; its body is drawn by the Team page, which docks the panel
  beside the whole page and shows it as a sheet at 980 px and narrower)
  [apps/web/src/banneret/rightPanelSurfaces.tsx:1-25] [apps/web/src/banneret/rightPanelContent.tsx:9-19]
  [apps/web/src/banneret/offices/TeamDock.tsx:46-127].
- **Panels beside a chat:** the right panel keeps at least 360 px first, then takes at most the room left after
  the chat column's 480 px [apps/web/src/hooks/usePreviewPanelInlineSize.ts:17]. So in a row narrower than
  840 px the chat gets less than 480 px. In a terminal narrower than 36 rem with a single terminal, the toolbar
  gets a strip of its own above the first line (with several terminals the toolbar is in the side list)
  [apps/web/src/components/ThreadTerminalDrawer.tsx] [apps/web/src/banneret/tabs/tabsFrame.css].

### Workspace switcher

The sidebar brand mark opens it from 768 px up. Below 768 px the sidebar is a sheet and the tabs bar is not
drawn, so the switcher is a button in the page header, right of the sidebar toggle: the workspace icon, with the
workspace's name from 640 px up. The page headers start after it. It is not drawn while the sidebar sheet is
open (the sheet has the brand mark), hidden while any other sheet is open (the right panel's), and not drawn on
`/welcome`
[apps/web/src/components/sidebar/SidebarChrome.tsx:175-177] [apps/web/src/banneret/WorkspaceSwitcher.tsx:84-90]
[apps/web/src/banneret/tabs/NarrowSwitcher.tsx:1-20] [apps/web/src/banneret/tabs/tabsFrame.css:12-40].

- The sidebar button and its tooltip name the current workspace, including **Default**. The narrow button
  shows the same name in its tooltip when the window leaves room only for the icon.
- Closing the sidebar sheet dismisses its tooltips. When the right panel sheet reaches the macOS window
  buttons, its tabs start to their right. Drag regions leave pointer input available to buttons, inputs,
  textareas, selects, links, summary elements, editable elements, elements with a tab index, and controls
  with the tab, button, switch, menu item or separator role. Header menus and dialogs, the Memory
  panel, and right-panel tabs also keep their controls available to the pointer.
  [apps/web/src/banneret/tabs/tabsFrame.css] [apps/web/src/components/ui/shared-tooltip.tsx]

- A radio list: **Default** first, then every workspace [apps/web/src/banneret/WorkspaceSwitcher.tsx:122-137].
- Rows for unreadable saved joins ("Re-join") and pending joins [apps/web/src/banneret/WorkspaceSwitcher.tsx:138-157].
- For an Enterprise workspace: My presence…, Join again…, Machines…, Leave… or Join on this machine… (shown as
  "Enrolment…" when this machine has a join record but has not joined)
  [apps/web/src/banneret/WorkspaceSwitcher.tsx:159-212].
- Always: New workspace…, Manage workspaces, Home [apps/web/src/banneret/WorkspaceSwitcher.tsx:213-228].
- Desktop, when turned on for the device: **Open workspace in new window**, after Manage workspaces. See
  [Workspaces and enrolment](workspaces-and-enrolment.md) [apps/web/src/banneret/WorkspaceSwitcher.tsx].
- **New workspace…** opens the Solo form from any workspace. **Solo (no company)** and **Enterprise**
  remain available throughout the Enterprise wizard, including for a linked company. Choosing Solo opens
  the name and project form. Saving it creates a workspace with no relay or company policy.
  The wizard applies a code renewal response and opens sign-in only while the same Enterprise dialog is active.
  [apps/web/src/banneret/WorkspaceDialog.tsx] [apps/web/src/banneret/EnterpriseWizard.tsx]
- The trigger shows "Outside collaborator" for an outside admission [apps/web/src/banneret/WorkspaceSwitcher.tsx:109-113].
- The choice is kept on this device under `banneret:active-workspace` [apps/web/src/banneret/workspacesStore.ts:61-68, 106-111].
- Sidebar rows keep the current workspace. A direct link, a notification or a widened palette search can open a
  thread in another workspace after confirmation. The confirmation names the workspace, and cancelling returns
  to the previous route [apps/web/src/banneret/WorkspacesHost.tsx]. Chat content is visible only while its
  thread belongs to the active workspace, including behind a modal. If the chat belongs elsewhere, the switcher
  restores the selected workspace's last available route, or opens Home [apps/web/src/banneret/useWorkspaceThreadRoute.ts]
  [apps/web/src/banneret/WorkspaceSwitcher.tsx].
- A notification for a thread outside the active workspace never shows its title. It names the thread's
  workspace ("A thread in `<workspace>` finished."), or names none when it cannot tell. An existing in-app toast
  also updates when the workspace changes [apps/web/src/banneret/workspaceNotifications.ts].
- Switching workspaces switches the company pages, because each Enterprise workspace has its own relay
  [apps/web/src/banneret/useEnterpriseFeed.ts:1-3].

### Open tabs (Chats mode, the default)

A tab is a thread, a linked thread, a draft, a chat conversation or a company page (`/today`, `/board`, `/map`,
`/feed`, `/needs`, `/team`, `/chats`, `/offer-machine`) [apps/web/src/banneret/tabs/tabs.logic.ts:1-34]. Each tab records the
workspace it was opened in; activating a page tab switches to that workspace first
[apps/web/src/banneret/tabs/tabActions.ts:19] [apps/web/src/banneret/tabs/tabsStore.ts:23-30].

| Tab state                     | Enter              | Leave                                                                      | Source                                         |
| ----------------------------- | ------------------ | -------------------------------------------------------------------------- | ---------------------------------------------- |
| Preview (italic, at most one) | open something new | double-click, pin, or send a message keeps it; opening another replaces it | [apps/web/src/banneret/tabs/tabs.logic.ts:2-4] |
| Kept                          | keep               | close, or evicted as least recently used                                   | same, [:99-104]                                |
| Pinned (implies kept)         | pin                | unpin; never evicted                                                       | same                                           |

- A draft tab whose draft is gone (an empty draft that no project reopens on is not saved) is closed when the app
  starts, so the start page's new draft is not a second "New thread" tab
  [apps/web/src/banneret/tabs/tabsRoute.ts:148-160].
- At most 20 tabs; the least recently used unpinned tab goes first, never the active one
  [apps/web/src/banneret/tabs/tabs.logic.ts:7, 99-104].
- Saved on this device under `banneret.tabs.v1`; a saved copy of another shape is wiped
  [apps/web/src/banneret/tabs/tabsStore.ts:1-2, 33-41].
- Live title, offline and gone are derived on render, never saved [apps/web/src/banneret/tabs/tabs.logic.ts:4].
- Names that start alike are cut in the middle so the differing end stays: shared start ≥ 16 characters, head ≥ 8,
  tail ≥ 8 [apps/web/src/banneret/tabs/tabTitle.logic.ts:1-56].
- The bar scrolls sideways and keeps the active tab in view [apps/web/src/banneret/tabs/tabStrip.tsx:91-102, 151].
- Click opens, double-click keeps, middle-click closes, right-click or Shift+F10 opens the tab menu, drag reorders
  [apps/web/src/banneret/tabs/TabsBar.tsx:1-3] [docs/banneret/enterprise.md:259-272].

### "Tabs show: Workspaces"

Settings → Appearance → **Tabs show** picks Chats (default) or Workspaces
[apps/web/src/banneret/tabs/TabsShowSetting.tsx:17-46]. In Workspaces mode the bar shows **Default**, then every
workspace in the switcher's order, named after it; long names use the middle cut. There are no project tabs
[apps/web/src/banneret/tabs/workspaceTabs.logic.ts:67-73].

- The tabs are not stored. The selected tab is the active workspace (`banneret:active-workspace`). Clicking a tab
  sets it as the switcher does. Choosing a workspace in the switcher or confirming a switch selects its tab
  [apps/web/src/banneret/tabs/WorkspaceTabsBar.tsx:70-107].
- Each workspace keeps the last chat or company page (with its search) shown in it, recorded in both modes. A
  thread or draft belongs to its own workspace, including No project. Company pages,
  channels and linked threads belong to the active one only when it has a relay
  [apps/web/src/banneret/tabs/WorkspaceTabsFollower.tsx:28-101].
- A tab click returns to that route. A switcher pick also restores it when a chat belongs elsewhere and falls back
  to Home when needed. A company page is
  saved only for the workspace chosen when its address came up, and the one found at start waits for the next
  address.
- On a desktop launch at Home, the app waits for connected machines' workspace copies and gives thread summaries
  a bounded wait before reopening the active workspace's last view. This works in either tab mode and with the
  tab bar hidden. An unavailable view falls back to Home, and a missing workspace copy leaves the saved selection
  in storage. A link opened directly follows the usual workspace confirmation.
  [apps/web/src/banneret/InitialDesktopWorkspaceView.tsx]

| State                               | Kept   | Set by                                                                   | Reset by                                                                |
| ----------------------------------- | ------ | ------------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| `mode`                              | saved  | the setting                                                              | a saved copy of another shape                                           |
| `lastRoutes[workspace]`             | saved  | a chat or company page coming up                                         | the next one; a saved copy of another shape                             |
| `shown` (address, chosen workspace) | memory | a new address with no tab click under way (a start records no workspace) | an address that is neither (Settings and Usage keep the value), restart |
| `selecting`                         | memory | a tab click; also makes the page below inert                             | that click finishing, a later click, restart                            |

- While `selecting` is set no route is recorded. A click overtaken by another click, switch or navigation does not
  navigate, and a click for a deleted workspace does nothing
  [apps/web/src/banneret/tabs/workspaceTabsActions.ts:190-235].
- The saved chat is gone when it is deleted or archived, belongs to another workspace, or its machine is not
  connected. For a chat the shell does not list, the click reads the thread's own state for at most 5 s; with no
  answer the thread route decides [apps/web/src/banneret/tabs/workspaceTabsActions.ts:72-139].
- With no saved route, or a gone one: Today for a joined company that offers it, else the newest chat of the
  workspace's own projects, else a new draft in its first project, else a No project draft
  [apps/web/src/banneret/tabs/workspaceTabsActions.ts:141-235].
- Tabs cannot be closed, pinned or moved. A tab leaves with its workspace. Left and right arrows move focus; Enter
  or Space selects [apps/web/src/banneret/tabs/WorkspaceTabsBar.tsx:51-58].
- Below 48 rem, or with the bar hidden, the bar is not drawn and the switcher changes the workspace.
- While `selecting` is set the page under the bar takes no input, and is dimmed after 0.3 s, because it is still
  the old workspace's page. A navigation the click did not cause (a sidebar chat, the switcher) ends it at once
  [apps/web/src/banneret/tabs/workspaceTabsActions.ts] [apps/web/src/banneret/tabs/TabsFrame.tsx:38-39].

### Tab look, marks and overflow

Both modes draw full-height text tabs; the active one is underlined on the bar's edge
[apps/web/src/banneret/tabs/tabStrip.tsx]. A tab carries at most one mark, strongest first
[apps/web/src/banneret/tabs/tabSignals.logic.ts]:

| Mark                     | On a chat tab                                         | On a workspace tab                        |
| ------------------------ | ----------------------------------------------------- | ----------------------------------------- |
| Amber, waiting on you    | "!" while its thread has an open approval or question | how many threads and agent questions wait |
| Green dot, unread        | a finished run not opened since                       | any such thread                           |
| Blue ring, agent working | its agent is working                                  | any such thread                           |

- The active tab shows only the amber mark. Page and team chat tabs have no mark.
- Marks are read from the threads' current state, so opening or answering clears them, with notifications on or
  off [apps/web/src/banneret/tabs/useTabSignals.tsx].
- A workspace tab counts the relay's items only for the company on screen. Following every joined company's
  Needs you in Workspaces mode is off by default; a browser turns it on by setting
  `banneret:workspace-tabs:follow-company-needs` to `1` in its storage and reloading. A company with Needs you
  off is not followed, and a followed one that is not on screen shows no chat notification
  [apps/web/src/banneret/tabs/useTabSignals.tsx] [apps/web/src/banneret/relayFeedStore.ts].
- When the tabs don't fit, the right edge fades and a button there carries the strongest mark among the tabs out
  of view (amber with how many wait). It scrolls to that tab [apps/web/src/banneret/tabs/TabOverflow.tsx].
- **Agent decision, pending approval.** The marks cover agents only: guest messages, and the relay's mentions,
  reviews, hand-offs and approval requests, are people's and mark nothing, and neither does a failed or
  usage-limited run, or a snoozed thread. Basis: no human-activity tracking, and the amber mark means an agent is
  waiting for an answer.
- **Agent decision, pending approval.** The sidebar's project filter does not mute tab marks. Basis: the filter
  lists only the active workspace's projects, so applying it would blank the other tabs.

### Company search and palette

- **`/` company search:** one dialog for the whole app over the active company's board cards, map items, feed
  entries, people and chat; off without a joined company and on Settings and Usage, which keep `/` for their own
  search [apps/web/src/banneret/CompanySearch.tsx:1-3, 362-406]. It asks the relay for nothing except chat search
  [docs/banneret/enterprise.md:241-247].
- **Search button:** the last action in every company page header, shown only while there is a company to search
  [apps/web/src/banneret/ui/PageHeader.tsx:1-35] [apps/web/src/banneret/ui/CompanySearchButton.tsx:1-19].
- **Command palette:** Switch workspace…, New workspace…, Show/Hide tabs bar, and Search the company… while a
  company is shown [apps/web/src/banneret/workspacePaletteItems.tsx:1-2]; also Open chats, Create channel… and Start DM…
  while the relay offers chat [apps/web/src/banneret/workspacePaletteItems.tsx:83-115]; also the Ports item, Pause everything /
  Resume automatic work, and Review my workflow [apps/web/src/banneret/workspacePaletteItems.tsx:91-120]. The palette's thread search covers the
  active workspace's threads [apps/web/src/banneret/useWorkspaceScopedThreads.ts:8].
- **Thread search** (sidebar and palette): a thread handed off to another machine is found once. The copy left
  behind is found while this app does not list its continuation, as the thread list shows it
  [packages/client-runtime/src/state/threadSearch.ts].

### Settings search

The fork adds these entries to T3's settings search [apps/web/src/banneret/settingsSearch.ts:1-74]:

| Entry                                                                                                                                                | Opens      |
| ---------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| Tabs show                                                                                                                                            | Appearance |
| Accounts, Tracker logins, Tailscale login, Relay identity and sign-in, Workspace roles                                                               | Accounts   |
| Pause new work, Stop all, Orchestrators, Team office, Today, Pinned chats                                                                            | Banneret   |
| Wake agents, Agents in company chat, My agents can read my DMs, Asks and auto-accept rules, Automatically accept hand-offs, Skills from Banneret Hub | Chat       |
| Memory, Use Banneret memory, Memory models, Import or sync memory                                                                                    | Memory     |

### Status marks and legend

- **Status mark:** a mark with its word; a ring means an agent works on the task; an optional reason on hover. Used
  by the Task tab, the Feed and search [apps/web/src/banneret/StatusLegend.tsx:1-47].
- **Status legend:** one chip per status with its icon, label and count; a zero count dims the chip; the ring chip
  explains "agent at work". Used on the Board [apps/web/src/banneret/ui/StatusLegend.tsx:1-70]
  [apps/web/src/banneret/BoardPage.tsx:689]. The order starts with needs you, blocked (only when counted), sent back
  [apps/web/src/banneret/ui/status.ts:49-103].

### Thread title menu

Ordinary and orchestrator threads use the title menu on web and desktop. It groups thread settings before
machine actions. This also applies to Default threads with no project. Side chats, subagents and workflow
transcripts have their own scoped menu on the pane title. Status chips sit beside the title while their
state applies. Dialogs return focus to the opener, and the Memory panel returns focus to the conversation.
The timeline and composer stay in the chat column, with scrolling inside the conversation and opened content. See [orchestrators](orchestrators.md#header-controls)
and [memory](memory.md#where-memory-appears-in-the-ui). [apps/web/src/banneret/chat/ThreadHeader.tsx]
[apps/web/src/banneret/chat/ThreadHeader.browser.test.tsx]

### Layout rules the fork enforces today

| Rule                                                                                                                     | How it is enforced                       | Source                                                                                        |
| ------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------- | --------------------------------------------------------------------------------------------- |
| Controls come from `components/ui`; pick a variant or size, never restyle with `className`                               | lint `shadcn/no-restyle`                 | [docs/internals/10_web-ui.md:3-13]                                                            |
| Style with Tailwind classes on the owning component; no inline static styles                                             | review                                   | [docs/internals/10_web-ui.md:15-25]                                                           |
| Compose or extend a component; repeated treatments become variants or slots                                              | review                                   | [docs/internals/10_web-ui.md:27-40]                                                           |
| Every file under `apps/web/src` compiles with React Compiler; no `useMemo`/`useCallback`                                 | lint and `reactCompilerCoverage.test.ts` | [docs/internals/10_web-ui.md:58-77]                                                           |
| Fork type scale: page title, card title, body, meta, micro, ref                                                          | `ui/tokens.ts`                           | [apps/web/src/banneret/ui/tokens.ts:20-28]                                                    |
| Spacing only on Tailwind steps 1, 2, 3, 4, 6, 8 (4–32 px)                                                                | convention in the kit                    | [apps/web/src/banneret/ui/tokens.ts:54-56]                                                    |
| Readable page width at most 1200 px, centred                                                                             | `data-layout="page"`                     | [apps/web/src/banneret/ui/tokens.css:131-133]                                                 |
| Team Office column: header, filters and canvas, at most 2400 px, centred                                                 | `data-layout="team-wide"`                | [apps/web/src/banneret/ui/tokens.css:137-139]                                                 |
| Page header: title, one-line summary, actions on the right (toggle group first, then outline small buttons), Search last | `PageHeader`                             | [apps/web/src/banneret/ui/PageHeader.tsx:9-35]                                                |
| An empty section collapses to one dashed quiet line (fact + hint)                                                        | `QuietLine`                              | [apps/web/src/banneret/ui/QuietLine.tsx:1-30]                                                 |
| The window never scrolls; panels scroll inside                                                                           | `expectNoPageScroll` in layout tests     | [apps/web/src/banneret/test/viewports.ts:195-201]                                             |
| Layout tests run at six sizes and save one screenshot per size                                                           | `forEachViewport`                        | [apps/web/src/banneret/test/viewports.ts:21-29, 151-167] [docs/banneret/maintaining.md:17-45] |

**The viewport matrix.** Every layout browser test runs at each size [apps/web/src/banneret/test/viewports.ts:21-29]:

| Id             | Width × height | Scale | Stands for           |
| -------------- | -------------- | ----- | -------------------- |
| `900x700`      | 900 × 700      | 1     | a narrow window      |
| `1920x1080`    | 1920 × 1080    | 1     | a common desktop     |
| `1920x1080@2x` | 1920 × 1080    | 2     | a 4K screen at 200 % |
| `2560x1080`    | 2560 × 1080    | 1     | ultrawide            |
| `3440x1440`    | 3440 × 1440    | 1     | ultrawide            |
| `3840x2160`    | 3840 × 2160    | 1     | a 4K screen at 100 % |

A screen that lays out differently below 768 px also has a case at 700 × 700 (`NARROW_VIEWPORT`). The narrow
workspace switcher has one [apps/web/src/banneret/tabs/NarrowSwitcher.browser.test.tsx].

- A test declares itself with `forEachViewport`, which names each case `[layout] … at <size>`
  [apps/web/src/banneret/test/viewports.ts:151-167].
- The helper checks the window really has the size and scale [apps/web/src/banneret/test/viewports.ts:89-96].
- Assertions: inside a frame, no page scroll, no overlap, unclipped, plus line length and centring
  [apps/web/src/banneret/test/viewports.ts:169-250] [docs/banneret/maintaining.md:28].
- Each case must capture a screenshot; captures run only with `VITE_LAYOUT_SHOTS` and one file at a time
  [apps/web/src/banneret/test/viewports.ts:163-166] [docs/banneret/maintaining.md:36-38].
- CI runs the matrix as its own step and uploads the `layout-screenshots` artifact; a PR that changes layout shows
  them [docs/banneret/maintaining.md:39-45].
- About 40 layout cases exist, covering Today, Needs, Board, Map, Team (office, list, person panel, empty states), Task dialog, channels, tabs, the
  sidebar and settings [apps/web/src/banneret/EnterpriseFeed.browser.test.tsx:285]
  [apps/web/src/banneret/TeamPage.browser.test.tsx:430] [apps/web/src/banneret/tabs/TabsLayout.browser.test.tsx:447].

On a phone, Banneret pages are the web UI in a browser. The [native phone apps](desktop-service-cli.md#phones) are
out of scope; their layout rule is T3's and covers no Banneret page
[docs/internals/11_mobile-layout.md:1-44] [docs/internals/12_mobile-navigation.md:1-20].

### Design mockups (development only)

A mockup of a new screen is drawn by the app itself, so it looks like the app. `T3CODE_MOCKUPS=1 vp dev` in
`apps/web` serves `/__mockups/<screen>?state=<state>&theme=light|dark`: the real shell and pages boot against an
in-memory environment with sample data, and no server runs. A build never includes it
[apps/web/src/banneret/mockupsEntry.ts:17]. The screens and their states are listed in [apps/web/mockups/manifest.ts:17], and
`node mockups/capture.ts <folder>` screenshots them and writes a review page.
CI renders every state in a unit test and fails if one throws or draws nothing
[apps/web/src/banneret/mockups.test.tsx:115]; it does not check how a state looks or where a piece lands.

The new pieces a mockup shows live in `apps/web/src/banneret/`, where the feature will use them. No product route
renders them until their screen is approved.

## Interactions

| Store (this device) | Key                              | Holds                                                                                     | Source                                                          |
| ------------------- | -------------------------------- | ----------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| Active workspace    | `banneret:active-workspace`      | workspace id, or none for Default                                                         | [apps/web/src/banneret/workspacesStore.ts:61]                   |
| Chat tabs           | `banneret.tabs.v1`               | tabs, active tab, hidden flag                                                             | [apps/web/src/banneret/tabs/tabs.logic.ts:8, 37-44]             |
| Workspace tabs      | `banneret.tabs.workspaces.v2`    | mode, and each workspace's last route (`""` is Default); the retired `.v1` key is deleted | [apps/web/src/banneret/tabs/workspaceTabs.logic.ts:9-12, 41-54] |
| Team view           | `banneret.team.view.<workspace>` | Office or List (an earlier release also saved Floor, which now counts as no choice)       | [apps/web/src/banneret/offices/TeamView.tsx:240]                |
| Today visit         | `banneret.today.visit.<relay>`   | `{opened, since}`                                                                         | [apps/web/src/banneret/relayFeedStore.ts:248]                   |

## Mechanism and shipped defaults

| Setting or rule           | Kind             | Shipped value                     | Where it is set       | Source                                                 |
| ------------------------- | ---------------- | --------------------------------- | --------------------- | ------------------------------------------------------ |
| Tabs show                 | default          | Chats                             | Settings → Appearance | [apps/web/src/banneret/tabs/workspaceTabs.logic.ts:54] |
| Tabs bar shown            | default          | on; hide from palette or tab menu | device                | [apps/web/src/banneret/workspacePaletteItems.tsx:1-2]  |
| Tabs bar breakpoint       | mechanism        | 48 rem                            | CSS                   | [apps/web/src/banneret/tabs/tabsFrame.css:20]          |
| Chat tab limit            | safety           | 20                                | code                  | [apps/web/src/banneret/tabs/tabs.logic.ts:7]           |
| Page width                | mechanism        | 1200 px max                       | CSS                   | [apps/web/src/banneret/ui/tokens.css:131-133]          |
| Today columns stack below | mechanism        | 1100 px                           | CSS                   | [apps/web/src/banneret/ui/tokens.css:157-161]          |
| Viewport matrix           | contributor rule | six sizes                         | `test/viewports.ts`   | [apps/web/src/banneret/test/viewports.ts:21-29]        |

## Known gaps

- No CI check requires an approved mockup or a design review. → [PRD-UI-ux-guide](../prd/PRD-UI-ux-guide.md).
- The Main orchestrator row is hidden by admission, not by a permission [apps/web/src/banneret/EnterpriseSidebarRows.tsx:107]. → no PRD.
- Planned, not built: Focus mode, one view across the workspaces a person opts in. → [Focus mode issue](https://github.com/CoreosG/banneret-hub/issues/590).

## Decisions

- [UI-03 Mockups at six window sizes before a new screen](../decisions/UI-03-mockup-first-six-sizes.md)
- [UI-04 Workspace tabs mean Banneret workspaces](../decisions/UI-04-workspace-tabs-mean-workspaces.md)
