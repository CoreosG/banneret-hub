# PRD-UI: Team page and office redesign

## Status

Approved PRD · 2026-12-01. Built in the Hub, including the panel controls for R9's Wake and R13's usage. The real
relay serves neither yet (see Agent decisions).

## Current behaviour (the known gap)

- Three views (Floor, List, Office) plus a collapsed "My office" and up to four filters, for any company size
  [apps/web/src/banneret/offices/OfficeViews.tsx:396-475].
- Floor is the default; Office is shown only after a person picks it
  [apps/web/src/banneret/offices/OfficeViews.tsx:318-324] [docs/banneret/enterprise.md:224].
- Floor's Hallway is collapsed, and rooms read "0 desks · 0 active" when nobody holds a claim or agent there
  [apps/web/src/banneret/offices/OfficeViews.tsx:135-136, 254].
- The Office canvas starts at 100 % zoom at the top-left; rooms have a fixed footprint from their desk count
  (at most 4 × 3 desks), so a small company gets small rooms in a large empty canvas
  [apps/web/src/banneret/offices/office/TeamOffice.tsx:418, 436-449] [apps/web/src/banneret/offices/office/layout.ts:26-30].
- Every person sprite has one size; agent count does not change it [apps/web/src/banneret/offices/office/layout.ts:53].
- The office meeting link is in the page toolbar and again on each room; the editor is shown in both places
  [apps/web/src/banneret/offices/OfficeViews.tsx:412-423, 260-263].
- Clicking a desk shows a small card inside the map area, not a page side panel
  [apps/web/src/banneret/offices/office/TeamOffice.tsx:319-334].
- A session whose task is on no board sits in the hallway, so a person working without a board task has no desk in
  any room [docs/banneret/relay-v1/README.md:782-786]. Whether this explains running agents missing from the page
  is **[UNVERIFIED]**: it needs a look at a live relay's team files.
- The relay always sends all four team features [relay internal/hub/enrolment/server.go:311-314].

## Requirements

**One page, one primary view**

- **R1.** Team has two views: **Office** (drawn) and **List** (text). Office is the default. Floor is removed; its
  room grouping becomes a "Group by room" option of List.
- **R2.** The view choice is kept on this device per workspace. Reduced motion or forced colours open List.
- **R3.** The page header holds the title, the view toggle and Search; nothing else
  ([PRD-UI-ux-guide](PRD-UI-ux-guide.md) placement rules).

**Office canvas**

- **R4.** The canvas fills the page area below the header. On first draw, and when the window or the room set
  changes, it zooms to fit every room and centres them. Manual zoom and pan stay available; a "Fit" control
  returns to the fitted view.
- **R5.** Rooms come from boards; the hallway holds people with no room. A person sits at their desk; their agents
  are small robots beside them.
- **R6.** A person's character grows with the number of their agents **working at the same time**, in four steps:
  none working, 1, 2–3, 4 or more. The largest step is capped so a full room still fits its footprint.
  The scales are 1.0, 1.25, 1.5 and 1.75. "Working" means the relay state `working`.
- **R7.** Robots show the agent states the relay sends (working, waiting, idle, not heard from, stopped) as they do
  today [apps/web/src/banneret/offices/office/layout.ts:60-70].
- **R8.** Running agents appear. An agent whose task is on no board appears in the hallway beside its owner, never
  hidden. The page's count of a person's agents equals the relay's agent count for that person.

**Person panel**

- **R9.** Clicking or pressing Enter on a person opens a side panel with: the presence and status line the person
  set, their agents with state and task, their claimed tasks, a Message button, and Wake for each agent when the
  viewer may wake it. Escape closes it and returns focus to the person.

**Office features**

- **R10.** The four office features (presence, status, sharing, meeting links) are relay settings
  (`team.features` in `hub.json`). They are off on a new relay, including one started from the configuration the
  fork ships. A company turns each on in its relay configuration. Sharing a person's connected machines is that
  person's choice. The relay advertises only the features that are on, and the Hub shows only those.
- **R11.** One meeting link per room, reached from the room's menu. The office-level link moves into the same menu
  of the hallway; no meeting link sits in the page toolbar. Editing needs `relay.admin` as today.
- **R12.** Presence and status are set only by the person, from "My presence…" in the workspace switcher. The
  Team page carries no "My office" section; machine sharing moves to that same dialog. Nothing on the page derives
  presence ([UI-01](../decisions/UI-01-no-human-activity-tracking.md)).
- **R13.** Usage sharing is opt-in: off on a new relay, including one started from the configuration the fork
  ships. When a company turns it on, it shows only the percentage of a provider window a person has used, never
  tokens or cost. (The contract's usage facts already carry only
  `usedPercent` [docs/banneret/relay-v1/README.md:181-184].) Usage is a fact about the person's provider accounts
  and their agents' consumption, not about the person's activity; it is allowed under
  [UI-01](../decisions/UI-01-no-human-activity-tracking.md) only as this opt-in percentage.

**Small companies and empty states**

- **R14.** Filters (find a person, board, agent state, presence) appear only when the company has 5 or more people.
- **R15.** Empty states are one sentence and one action:
  - no other person: "Only you so far." with **Invite people**;
  - no board: "No rooms yet. Rooms come from boards." with **Add a board** (a link to the relay's board settings
    help);
  - never "0 desks" or a blank canvas.
- **R16.** No leaderboard, ranking or score of people anywhere on the page.

**Process**

- **R17.** The redesign starts from mockups at the six viewport sizes, using an open-source virtual office (for
  example WorkAdventure or a Gather-style clone) as the visual reference, approved by an approver before code
  ([UI-03](../decisions/UI-03-mockup-first-six-sizes.md)).

## Acceptance criteria

1. Opening Team for the first time shows the Office view, with every room visible and centred, at 900×700 and at
   3840×2160.
2. Resizing the window refits the rooms; after a manual zoom, "Fit" restores the fitted view.
3. A person with 0, 1, 3 and 5 working agents is drawn at four distinct sizes; 5 and 9 agents draw the same size.
4. An agent whose task is on no board shows in the hallway next to its owner.
5. Clicking a person opens the side panel with status, agents, tasks and Message; Wake shows only when allowed.
6. With 1–4 people no filter controls render; with 5 they render.
7. A company with no boards shows the "No rooms yet" state with its action; no text reads "0 desks".
8. A meeting link appears only in room menus, once per room.
9. On a new relay, including one started from the configuration the fork ships, the page shows no presence,
   status, sharing or meeting controls until the company turns each on.
10. No page text or API field ranks people.
11. The Team layout cases pass at all six sizes with screenshots.

## Mechanism vs default

- Mechanism: rooms from boards, the four features, the person panel, size steps.
- Shipped default: Office view.
- Opt-in: the four office features are off on a new relay, including one started from the configuration the fork
  ships; a company turns each on in its relay configuration. Sharing a person's connected machines is that
  person's choice.
- Fixed rule (no setting changes it): presence is only self-set.
- Opt-in: the usage display is off on a new relay; when a company turns it on it shows only a percentage, never
  tokens or cost.

## Out of scope

- Calls or audio in the app.
- Who may wake whom (CHAT, [map/chat.md](../map/chat.md)).
- Sharing presets `company` and `community` as templates.

## Open points

- The exact empty-state target of **Add a board**: boards are relay configuration today
  ([map/boards-and-maps.md](../map/boards-and-maps.md)); there is no in-app board editor.
- Whether the presence reminder ("You're shown as Away. Change?") stays.

## Agent decisions

Each is an agent decision pending approval, not an approved decision. They were made while building.

1. **Size steps are 1.0, 1.35, 1.7 and 2.0**, not R6's 1.0, 1.25, 1.5 and 1.75. Basis: at 900 × 700 the narrower
   steps drew within a few pixels of each other. The steps are still none, 1, 2 to 3, and 4 or more working agents,
   and each step is drawn in whole art pixels (a merged step grows by one art pixel) so no two merge.
2. **Wake wakes the person's main orchestrator** (R9, which says each agent). Agent decision, pending review: one
   Wake per person, on their main orchestrator, sent as a fixed direct message so CHAT's consent, role and pause
   rules decide it; the relay gets no wake call.
3. **The usage percentage waits for the relay** (R13). Agent decision, pending review: it shows to
   the person themself and to a role with `usage.seeShared`, from the machines that report `shareUsage`.
4. **R10's setting is `teamFeatures`**, a top-level list in `hub.json`, not `team.features`. Absent or empty
   advertises none, so a new relay starts with all four off. Basis: the relay keeps its other Today and Team
   settings as top-level keys (`stuckFoldSeconds`, `criticalRecipients`).
5. **The office column is wider than a page of text**: header, filters and canvas share one column of at most
   2,400 px, so the canvas frame lines up with the header and rooms scale up on a 4K screen; List keeps 1,200 px.
6. **The community "Show machines" checkbox is gone.** Machine sharing is already each person's choice, hidden by
   default in a community, so a shared machine is listed in the person panel.
7. **Below a fit of 22 %** (a company of dozens of rooms) rooms draw without labels; zoom in to read them.
8. **Rooms with no desk** draw as a full room with only their name.
9. **A person who never set a presence has none**: the relay stores no value (absent, not Off) and the Hub shows
   nothing for them (no dot, no word, an occupied chair). The relay contract changes with it
   (`docs/banneret/relay-v1/`). A chosen Off shows as Off everywhere. Basis: UI-01 (presence is only what a person
   sets) cannot hold while the Hub reads a stored Off as a choice, and there is no compatibility to keep before
   launch.
10. **`/team?person=<login>` opens the person's panel**, in either view, and sets no filter, so a search result
    in a company of two to four people leaves nothing hidden that the page offers no way to clear.
11. Agent decision, pending review: Wake and usage are two relay flags, `wake` and `usage`, each off until the
    company lists it in `teamFeatures`.
12. Agent decision, pending review: the Hub reads them one person at a time (`GET /team/people/{personId}`), so the
    shared team files carry no usage and nothing viewer-specific.
13. Agent decision, pending review: waking another person needs both `agents.dm` and `agents.wakeOthers`; one's own
    orchestrator needs neither.
14. Agent decision, pending review: the wake message is "Wake: please check what is waiting for you and continue
    your work.", with no field for the sender to type in.
15. Agent decision, pending review: a person's usage per provider window is the highest figure among their sharing
    machines, because heartbeats name no account.
16. Agent decision, pending review: Wake and usage are drawn from existing components with no mockup and left for
    the final design pass. The sharing checkbox reads "Share usage percentages and stopped-agent reasons".
17. Agent decision, pending review: the panel shows no reset time for a usage window, because the start of the
    window follows from it, and with it when the person was working.
18. Agent decision, pending review: the panel reads Wake and usage once when it opens a person and does not refresh
    them, so a figure never moves while someone watches it.

## Folds into

[map/team-and-office.md](../map/team-and-office.md).

## Sources

[apps/web/src/banneret/offices/OfficeViews.tsx:298-571] [apps/web/src/banneret/offices/office/TeamOffice.tsx:413-672]
