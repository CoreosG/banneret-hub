# Team and office

**Status:** Approved · 2026-12-01

> Reflects this change to the fork on top of `a20352b5` and relay `3a529fbcb`. Map = shipped and approved.

## What it is

Team is the company page that shows who is in the company, what their agents are doing and which tasks they
hold. It reads the relay's team files and draws them in two views: **Office** (a drawn isometric office, the
default) and **List** (text). A third view, [Setup](#setup-view), shows each company machine's company skills. A **room** is one board; a **desk** is the place, in that room, of a person who holds
a claim or runs an agent there. A person's agents are small robots in front of their desk. Clicking a person opens
a side panel with their agents and tasks.

Presence is only what a person sets: available, focusing, away or off, plus a short status line. Machine heartbeats
never change a person's presence. Agents' state is shown. The app has no calls: a room or the office can carry one
meeting link, which opens in the system browser.

The four office features (presence, status, machine sharing, meeting links) show only when the relay advertises
them. A company with none turned on sees an office of rooms, people and agents and nothing else.

## Parts

| Part                                                     | Where                                                                     | Source                                                                                                                |
| -------------------------------------------------------- | ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Team page, route `/team`; the page frame                 | web `TeamPage.tsx`, `TeamFrame.tsx`                                       | [apps/web/src/routes/_chat.team.tsx:3] [apps/web/src/banneret/TeamPage.tsx:19-74]                                     |
| Header, view toggle, filters, empty states, List         | web `offices/TeamView.tsx`                                                | [apps/web/src/banneret/offices/TeamView.tsx:216-627]                                                                  |
| Office stage: canvas, camera, room chips, labels, zoom   | web `offices/office/TeamOffice.tsx`, `stage.ts`, `camera.ts`              | [apps/web/src/banneret/offices/office/TeamOffice.tsx:208-782] [apps/web/src/banneret/offices/office/stage.ts:379-495] |
| Who has a desk, who is seated, size steps                | web `offices/office/rooms.ts`, `layout.ts`                                | [apps/web/src/banneret/offices/office/rooms.ts:56-110] [apps/web/src/banneret/offices/office/layout.ts:40-52]         |
| Person panel (a `person` tab of the right panel)         | web `offices/TeamDock.tsx`, `offices/PersonPanel.tsx`, `personSurface.ts` | [apps/web/src/banneret/offices/TeamDock.tsx:46-127] [apps/web/src/banneret/offices/PersonPanel.tsx:151-267]           |
| Counts, claims, machines                                 | web `offices/DeskDetails.tsx`, `AgentActivity.tsx`                        | [apps/web/src/banneret/offices/DeskDetails.tsx:15-30]                                                                 |
| Presence, sharing and meeting dialogs; presence reminder | web `offices/OfficeSettings.tsx`                                          | [apps/web/src/banneret/offices/OfficeSettings.tsx:35, 113, 180, 250]                                                  |
| "My presence…" in the workspace switcher                 | web `WorkspaceSwitcher.tsx`                                               | [apps/web/src/banneret/WorkspaceSwitcher.tsx:72-80, 162]                                                              |
| Team reads (summary, people, rooms, hallway, agents)     | app server `relay/RelayFeed.ts`                                           | [apps/server/src/banneret/relay/RelayFeed.ts:1355, 1685-1700]                                                         |
| Team routes and snapshot                                 | relay `enrolment/team_routes.go`, `team_snapshot.go`, `team.go`           | [relay internal/hub/enrolment/server.go:205-211]                                                                      |
| Presence store                                           | relay `store/relay_team.go`                                               | [relay internal/hub/store/relay_team.go:15-18]                                                                        |

## Behaviour

### Team section and flags

- The relay advertises Team version 2 with the flags of the features the company turned on (`presence`, `status`,
  `sharing`, `meeting_links`, `wake`, `usage`), possibly none, plus `team {preset, stoppedKeptSeconds}` in
  capabilities [docs/banneret/relay-v1/README.md#team]. The Hub shows a feature only when its flag is there: no presence
  dot or status line, no "My presence…" part, no machine list, no meeting link or room menu entry otherwise
  [apps/web/src/banneret/offices/TeamView.tsx:216-221] [apps/web/src/banneret/WorkspaceSwitcher.tsx:72-80].
- The relay advertises the list in its `teamFeatures` setting in `hub.json`, in that order. Absent or empty
  advertises none, so a new relay starts with every feature off; a company turns each one on there
  [relay internal/hub/config/config.go:190-192] [relay internal/hub/enrolment/server.go:319-321]. The relay refuses
  an unknown or repeated name at start-up [relay internal/hub/config/config.go:535-537]. The fake relay takes the
  list as an option and defaults to all four [packages/banneret-relay-fake/src/fake.ts:4057].
- The page needs the `hub.team` permission [apps/web/src/banneret/useEnterpriseFeed.ts:60-62].
- Presets are `company` and `community`; they share one wire format [docs/banneret/relay-v1/README.md:771].

### Rooms, desks and the hallway

- A room is a board. A session goes to the first board, in board order, that holds its task; it matches by task id,
  or by branch and project key [docs/banneret/relay-v1/README.md:784-786].
- A session with no board task is in the **hallway** when its owner is in the viewer's people scope. A session
  tied to a task needs the same board and repository access as its card. If an explicit task ID cannot be
  resolved, the relay omits the session because it cannot check access
  [docs/banneret/relay-v1/README.md:441] [docs/banneret/relay-v1/README.md:939]
  [packages/banneret-relay-fake/src/fake.ts:2586-2591].
- A desk belongs to a person with a claim or an agent in that room
  [docs/banneret/relay-v1/README.md:786] [apps/web/src/banneret/offices/office/rooms.ts:56-90]. The Hallway also
  seats everyone with no desk in any room, and shows their visible hallway agents beside them. The Hallway is
  drawn only when it holds someone, or when a relay admin has meeting links on and can add the office link.
- With presence off everyone with a desk is seated, and so is a person who never set a presence. With presence on, a
  person who chose Away or Off leaves the chair empty; available and focusing sit
  [apps/web/src/banneret/offices/office/rooms.ts:29].
- A person's own room choice (`seatBoard`) wins when they have a desk there; otherwise the first room in board order
  [apps/web/src/banneret/offices/TeamView.tsx:297-310] [docs/banneret/relay-v1/README.md:803].
- A room with no desks is drawn as a full room with only its name; a room shows at most twelve desks, then "N more",
  which opens List for that room [apps/web/src/banneret/offices/office/layout.ts:47-52].

### Agent states

Each top-level agent (one with no parent thread) is counted once, with the most urgent state among it and its
subagents: waiting, not heard from, working, idle, stopped [docs/banneret/relay-v1/README.md:787-790]. A subagent
waiting on permission makes its parent count as waiting.

| State          | Enter                                              | Leave                                          | Source                                     |
| -------------- | -------------------------------------------------- | ---------------------------------------------- | ------------------------------------------ |
| Working        | heartbeat says working                             | next heartbeat                                 | [docs/banneret/relay-v1/README.md:817-819] |
| Waiting        | running and waiting for a permission or a question | answered                                       | [docs/banneret/relay-v1/README.md:817]     |
| Idle           | running, any other wait                            | next heartbeat                                 | same                                       |
| Not heard from | no heartbeat for 90 s                              | heartbeat; dropped after 24 h or on revocation | [docs/banneret/relay-v1/README.md:818]     |
| Stopped        | session ended                                      | dropped after 3,600 s                          | [docs/banneret/relay-v1/README.md:816]     |

The reason a stopped agent stopped (e.g. a usage limit) is shown only when its owner turns on `shareUsage`; it is
off by default [apps/web/src/banneret/offices/OfficeSettings.tsx:112-118, 146-164]. The app server sends usage
percentages only when the person saved Sharing with the box ticked on a machine that is not Hidden, and the company
allows `usageDisplay`; a person who never saved Sharing sends none
[apps/server/src/banneret/relay/Enrolment.ts sharesUsageFrom]. Usage access ("Show agent usage?") is a separate,
local permission to read an agent's history and sign-in files; it does not decide sharing. `since` changes when the state
changes. Office robots use these sprites: working, idle, stopped, usage-limit, waiting-on-you (viewer's own),
waiting-on-someone-else, not-heard-from [apps/web/src/banneret/offices/office/layout.ts:87-96]. Labels in the
filters: Working, Waiting, Idle, Not heard from, Stopped [apps/web/src/banneret/offices/DeskDetails.tsx:19-26].

A person's character grows with the agents they have **working at the same time**, in four steps: none, one, two or
three, four or more, drawn 1, 1.35, 1.7 and 2 times the base size. The count is the relay's, across every room
[apps/web/src/banneret/offices/office/layout.ts:40-46]. Each step is drawn at a whole number of device pixels, so
the four steps always differ [apps/web/src/banneret/offices/office/stage.ts:80-110].

### Presence and status

Presence is self-set. The relay stores `off`, `available`, `focusing` or `away` once the person chooses one, and a
status line of at most 80 UTF-8 bytes; a person who never chose has no presence value, and the Hub shows nothing
for them: no dot, no word, an occupied chair. A chosen Off shows as Off on every surface (a hollow dot on the
label, "Off" in List and in the panel); person objects carry no timestamps [docs/banneret/relay-v1/README.md:805-806]
[relay internal/hub/store/relay_team.go:15].

| Event                                      | Stored result                                                             | Source                                     |
| ------------------------------------------ | ------------------------------------------------------------------------- | ------------------------------------------ |
| New person or store wipe                   | no presence, empty status, no chosen room                                 | [docs/banneret/relay-v1/README.md:797-803] |
| `PUT /team/me`                             | only the supplied fields change; null clears; `team.changed` is broadcast | same                                       |
| Hub closes, machine sleeps, relay restarts | values kept                                                               | same                                       |
| Chosen room gone, or no desk there         | first desk in board order shown; obsolete choice cleared on next edit     | same                                       |
| Person removed                             | row deleted                                                               | same                                       |

People set presence only in **My presence…** in the workspace switcher; the Team page has no settings
[docs/banneret/enterprise.md:229-233]. The item shows when presence, status or sharing is on, and holds only the
parts that are on. In a company preset, opening the Hub while Away or Off shows a private "You're shown as Away.
Change?" reminder [apps/web/src/banneret/offices/OfficeSettings.tsx:250-315].

### Sharing per machine

Each heartbeat carries the machine's sharing choice: `hidden`, `agents_only` or `agents_and_name`; missing means
hidden [docs/banneret/relay-v1/README.md:811-815]. Hidden machines add no sessions. Only `agents_and_name` lists the
machine name; otherwise claims show `<login>/private`. The Hub's default is `agents_only` for a company and `hidden`
for a community [apps/web/src/banneret/offices/OfficeSettings.tsx:113-118]. A person sets it, for the machine they
are on, in **My presence…**; other people's machines are listed in the person panel when they share.

### Meeting link

- An office link and one link per room [docs/banneret/relay-v1/README.md:807-809].
- Set with `PUT /team/office` or `PUT /team/rooms/{board}`; HTTPS only, no credentials, at most 300 bytes; never
  fetched; both writes emit `team.rooms_changed` [relay internal/hub/enrolment/team_routes.go:50-97, 278].
- Changing a link needs `relay.admin`; others get 403 "Only relay administrators can change meeting links."
  [relay internal/hub/enrolment/team_routes.go:59-62].
- The link lives in the room's name chip menu (⋯), once per room; the Hallway's menu carries the office link. The
  menu opens the link in the system browser on the desktop app; a small link mark on the chip says one exists. A
  relay admin sees **Add** or **Edit meeting link…**; anyone else sees only the link
  [apps/web/src/banneret/offices/office/TeamOffice.tsx:92-206].

### Views

- **Office** (default). One canvas under the header, in the same centred column as the header. It zooms to fit every
  room and centres them on first draw, on resize and when the rooms or the team change, as long as the person has
  not zoomed by hand. The fit has no upper cap: a small company grows with the window. Wheel, pinch, + and − zoom;
  drag pans; **Fit** returns to the fitted view. Rooms use the column count that fits largest.
  [apps/web/src/banneret/offices/office/stage.ts:379-495] [apps/web/src/banneret/offices/office/camera.ts:1-70]
- Each room has a name chip above it (name, a link mark when it has a meeting link, a ⋯ menu when the menu has
  anything in it). A person has a label on their desk, and each room picks its own wording: full name, first name,
  initials, then initials only, the longest that costs no label more height than the shortest does and keeps the
  room's labels clear of every other room's sprites, chips and labels. A label hangs 4 px above the top of its own
  desk's sprites, and a label that would touch another label or any sprite goes up above it, so in a crowded room
  labels stack above the people; hover or focus shows the full name. Below a fit of 22 % (a very large company)
  rooms draw without labels, and each person's sprite stays clickable; zoom in to read the names. In a small office
  (60 people or fewer, as in a phone-width window) those sprites are named buttons that arrow keys reach and that
  return focus after the panel closes [apps/web/src/banneret/offices/office/stage.ts:160-230, 497-531].
- Clicking a person, or pressing Enter on their label, opens the person panel and selects the label; Escape, the
  panel's **Close panel** button or the tab's × closes it and returns focus to the person's label (or List row).
  Arrow keys move among labels, robots and room menus. A link to `/team?person=<login>`, which a search result
  opens, opens that person's panel in either view and is then removed from the address; it sets no filter.
- **List** is a virtual list with 48 px rows, 25 drawn: character, name, presence dot and status when on, claims,
  agent activity, agent counts, **Message**. **Group by room** (a switch in the list's own header) adds a 48 px
  heading row per room, then the Hallway. The card stops at its rows and fades at the bottom while more is below.
  [apps/web/src/banneret/offices/TeamView.tsx:312-358, 526-600]
- The header holds the title, a one-line summary, the Office/List(/Setup) toggle and Search, nothing else. Filters (find a
  person, rooms, agent states, presence when on) appear in one row under it for a company of five or more people
  only; with no match one quiet line offers **Clear filters**. A presence filter in the address is ignored while
  presence is off. Filters live in the URL
  [apps/web/src/banneret/offices/TeamView.tsx:360-400].
- Empty states are one sentence and one action above the canvas: "Only you so far." with **Invite people** (the
  relay address, **Copy**, and a "How joining works" link); "No rooms yet. Rooms come from boards." with **Add a
  board** (a link to the Board section of the Enterprise guide); with both, the rooms line wins. "Nobody is here yet." when the directory is
  empty. There is no "0 desks".

The choice of view is kept per workspace on this device under `banneret.team.view.<workspace>`. The URL wins, then
the saved choice; with neither, Office opens, except that reduced motion, forced colours or a window under 480 px
open List. A saved value other than Office, List or Setup (an earlier release saved Floor) counts as no choice
[apps/web/src/banneret/offices/TeamView.tsx:240-250].

### Setup view

Offered while the workspace's `skills` feature is on. It reads once when opened and changes nothing
[apps/web/src/banneret/TeamSetupPanel.tsx]: the set the company offers now (`bundleSha`) and `GET /machines`,
whose `setup {state, bundleSha}` each machine reports once its person turns on
[company skills](skills-and-instructions.md#served-skills-on-a-machine). Revoked machines are left out; an
outside member without `hub.machinesAll` sees their own.

| Row     | Second line                     | When                                      |
| ------- | ------------------------------- | ----------------------------------------- |
| In sync |                                 | Up to date, on the set offered now        |
| In sync | Updating after the current turn | The machine says `updating`               |
| Drift   | Behind the latest version       | `outdated`, or up to date on an older set |
| Drift   | Changed on this machine         | The machine says `changed`                |
| Off     | Not turned on                   | No `setup`                                |

Drifted machines come first, machines without company skills last. Each row shows the first 7 characters of its
version, with the full value on hover. Instead of the table:

| Shown                                                | When                     | Action                   |
| ---------------------------------------------------- | ------------------------ | ------------------------ |
| "No machine installs company skills yet."            | Every machine is off     | Turn on for this machine |
| "Your company doesn't serve skills to machines yet." | No installable set       | Open company settings    |
| "Couldn't load machine setup"                        | The relay did not answer | Try again                |

### Person panel

A `person` tab of the right panel, docked beside the whole page at 980 px and wider and a sheet over it below
[apps/web/src/rightPanelLayout.ts:1] [apps/web/src/banneret/offices/TeamDock.tsx:46-127]. One person at a time:
choosing another replaces the tab. It shows the person's character and name, the presence and status they set (when
those features are on), **Message** (the one primary button, when direct messages are on), **Wake** beside it (when
the viewer may wake them), their **Agents** (state, task, room, and how long a waiting agent has waited), their
**Claimed tasks** (each opens the Task tab), their **Usage** (when the viewer may see it and they share it) and, when
they share, their **Machines**. A section with nothing in it (no agents, no claimed tasks) is one quiet line with no
heading and no count; a room whose file cannot be read is one quiet line with **Retry**. A **Close panel** button
sits in the header, since the tab's own × shows only on hover. Agent facts only: nothing on it says when a person was last active
[apps/web/src/banneret/offices/PersonPanel.tsx:151-267]. A canvas next to the docked panel refits to the space left.

### Wake and usage for one person

The app server answers `server.banneretTeamPerson {relayOrigin, action}`. The person panel reads it when it
opens a person, again when the window is back in focus and every 15 s, and only when the team section has `wake` or
`usage`
[apps/server/src/banneret/relay/TeamPerson.ts; apps/web/src/banneret/offices/PersonControls.tsx].

| Action                 | Answer                                                            |
| ---------------------- | ----------------------------------------------------------------- |
| `read {personId}`      | `controls {canWake, usage?}`; both empty when neither is offered  |
| `wake {personId, key}` | `sent`, or `refused {message, code?}`. Confirmed like a chat post |

- **Wake** is offered when the relay's team section has `wake`, its chat reaches agents by direct message, Team
  office and Team chat are on in the workspace, the viewer's role has `agents.dm` and `agents.wakeOthers` (neither
  for their own), and the relay's per-person read names the agent. It is then one direct message to that person's
  main orchestrator with fixed text; the relay decides the wake as for any message
  ([chat.md](chat.md)).
- **Usage** is offered when the team section has `usage`, Usage display and Team office are on, and the viewer is
  that person or holds `usage.seeShared`. It is a percentage per provider window, never tokens or cost.
- **Wake** reads **Wake sent** once the relay has the message; a refusal shows the relay's reason under the buttons.
- **Usage** draws one meter per provider window with its percentage. It shows no reset time: when a window resets
  says when it started, and so when the person was working.
- With neither flag the Hub makes no call, and the panel shows neither. A read that fails shows neither.
- The sharing checkbox for both usage and stopped-agent reasons reads "Share usage percentages and stopped-agent
  reasons" [apps/web/src/banneret/offices/OfficeSettings.tsx].

## Interactions

Team session rows carry the provider driver kind from the machine's activity fact.
[Relay v1 `TeamSession` and `ActivityFact`](../../banneret/relay-v1/openapi.yaml).

| Call or event                                                                                | Shape                                                                | Source                                                                                                |
| -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Snapshot `team`, `team.people`, `team.room.<board>`, `team.hallway`                          | 50 boards / 64 KiB; 500 people / 160 KiB; 300 sessions / 96 KiB each | [docs/banneret/relay-v1/README.md:774-782]                                                            |
| `GET /team/people`, `/team/rooms/{board}/sessions`, `/team/hallway/sessions`, `/team/agents` | cursor, `limit` 1–100 (default 100)                                  | [docs/banneret/relay-v1/README.md:792-796]                                                            |
| `GET /team/heartbeats?sessions=a,b`                                                          | at most 50 ids; read every 15 s only while visible                   | [docs/banneret/relay-v1/README.md:819-820]                                                            |
| `GET /team/people/{personId}`, only with `wake` or `usage`                                   | `{id, wake?: {handleId}, usage?: UsageFact[]}`                       | [docs/banneret/relay-v1/README.md#one-person-wake-and-usage]                                          |
| `PUT /team/me`                                                                               | `{presence?, status?, seatBoard?}`                                   | [relay internal/hub/enrolment/server.go:205] [docs/banneret/relay-v1/examples/team-presence.json]     |
| `PUT /team/office`, `PUT /team/rooms/{board}`                                                | `{meetingUrl}`                                                       | [relay internal/hub/enrolment/server.go:206-207]                                                      |
| `team.changed`, `team.rooms_changed`                                                         | live only, no replay id                                              | [docs/banneret/relay-v1/README.md:800, 809] [docs/banneret/relay-v1/examples/event-team-changed.json] |

## Mechanism and shipped defaults

| Setting or rule                                     | Kind                 | Shipped value                              | Where it is set                         | Source                                                                                           |
| --------------------------------------------------- | -------------------- | ------------------------------------------ | --------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Team flags presence, status, sharing, meeting links | mechanism            | none (the Hub shows only those advertised) | `teamFeatures` in `hub.json`            | [relay internal/hub/config/config.go:190-192] [relay internal/hub/enrolment/server.go:319-321]   |
| Preset                                              | default              | `company`                                  | `team.preset` in `hub.json`             | [relay internal/hub/enrolment/machines.go:257-261] [relay internal/hub/config/config.go:386-387] |
| Default sharing                                     | default              | agents only (company), hidden (community)  | Hub, from preset                        | [apps/web/src/banneret/offices/OfficeSettings.tsx:113-118]                                       |
| Share usage and stopped-agent reasons               | privacy, default off | off                                        | per machine                             | [apps/web/src/banneret/offices/OfficeSettings.tsx:116]                                           |
| Not heard from after                                | safety               | 90 s                                       | relay                                   | [relay internal/hub/store/relay_team.go:18]                                                      |
| Keep stopped agents                                 | fixed in code        | 3,600 s                                    | relay capabilities `stoppedKeptSeconds` | [docs/banneret/relay-v1/README.md:771, 816]                                                      |
| Status line                                         | safety               | 80 bytes                                   | relay                                   | [docs/banneret/relay-v1/README.md:805]                                                           |
| Meeting link                                        | safety               | https, 300 bytes, no credentials           | relay                                   | [relay internal/hub/enrolment/team_routes.go:63-74]                                              |
| Who edits meeting links                             | mechanism            | `relay.admin` permission                   | relay roles                             | [relay internal/hub/enrolment/team_routes.go:59]                                                 |
| Presence values                                     | mechanism            | closed set off/available/focusing/away     | relay store                             | [relay internal/hub/store/relay_team.go:15]                                                      |

## Known gaps

- The real relay serves neither the `wake` nor the `usage` flag yet, so against it the panel shows neither. → PRD R9,
  R13.
- Sizes of the people and their position at the desk: a person seated behind the desk shows the size step mostly in
  head and shoulders. → no PRD.
- The preset name decides default sharing, the presence reminder and machine visibility. → no PRD.
- The stopped-agent keep time is fixed in code (`TeamStoppedFor`) [relay internal/hub/store/relay_team.go:17].

## Decisions

- [UI-01 No tracking of human activity](../decisions/UI-01-no-human-activity-tracking.md)
- [UI-02 A drawn office with a simple view, rooms from boards, a meeting link and no calls](../decisions/UI-02-office-rooms-meeting-link.md)
