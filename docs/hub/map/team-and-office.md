# Team and office

**Status:** Approved · 2026-12-01

> Reflects fork `dc78f29f` (0.1.1307) and relay `1b83753c`. Map = shipped and approved.

## What it is

Team is the company page that shows who is in the company, what their agents are doing and which tasks they
hold. It reads the relay's team files and draws them in three views today: **Floor** and **List** (text) and
**Office** (a drawn isometric office). A **room** is one board; a **desk** is the place, in that room, of a person who holds a
claim or runs an agent there. A person's agents are small robots at their desk.

Presence is only what a person sets: available, focusing, away or off, plus a short status line. Machine heartbeats
never change a person's presence. Agents' state is shown. The app has no calls: a room or the office can carry one
meeting link, which opens in the system browser.

This page describes the shipped mechanisms (rooms from boards, self-set presence, agent states, meeting link). The
redesigned layout is in [PRD-UI-team-and-office-redesign](../prd/PRD-UI-team-and-office-redesign.md).

## Parts

| Part                                                  | Where                                                                  | Source                                                                            |
| ----------------------------------------------------- | ---------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Team page, route `/team`                              | web `TeamPage.tsx`                                                     | [apps/web/src/routes/_chat.team.tsx:3] [apps/web/src/banneret/TeamPage.tsx:40-86] |
| View switch, filters, Floor (rooms + hallway), List   | web `offices/OfficeViews.tsx`                                          | [apps/web/src/banneret/offices/OfficeViews.tsx:298-571]                           |
| Office canvas, camera, room layout                    | web `offices/office/TeamOffice.tsx`, `layout.ts`, `camera.ts`          | [apps/web/src/banneret/offices/office/TeamOffice.tsx:413-672]                     |
| Desk and agent details, counts, claims                | web `offices/DeskDetails.tsx`, `AgentDetails.tsx`, `AgentActivity.tsx` | [apps/web/src/banneret/offices/DeskDetails.tsx:19-26, 114]                        |
| Presence, sharing, meeting editors; presence reminder | web `offices/OfficeSettings.tsx`                                       | [apps/web/src/banneret/offices/OfficeSettings.tsx:34, 112, 178, 234]              |
| Meeting link                                          | web `offices/Meeting.tsx`                                              | [apps/web/src/banneret/offices/Meeting.tsx:4-23]                                  |
| "My presence…" in the workspace switcher              | web `WorkspaceSwitcher.tsx`                                            | [apps/web/src/banneret/WorkspaceSwitcher.tsx:158]                                 |
| Team reads (summary, people, rooms, hallway, agents)  | app server `relay/RelayFeed.ts`                                        | [apps/server/src/banneret/relay/RelayFeed.ts:1338, 1668-1683]                     |
| Team routes and snapshot                              | relay `enrolment/team_routes.go`, `team_snapshot.go`, `team.go`        | [relay internal/hub/enrolment/server.go:205-211]                                  |
| Presence store                                        | relay `store/relay_team.go`                                            | [relay internal/hub/store/relay_team.go:15-18]                                    |

## Behaviour

### Team section and flags

- The relay advertises Team version 2 with flags `presence`, `status`, `sharing`, `meeting_links`, plus
  `team {preset, stoppedKeptSeconds}` in capabilities [docs/banneret/relay-v1/README.md:756-758].
- Today the relay always sends all four flags when it has a team directory
  [relay internal/hub/enrolment/server.go:311-314]. The Hub checks each flag before showing its feature
  [apps/web/src/banneret/offices/OfficeViews.tsx:410-423, 466-474].
- The page needs the `hub.team` permission [apps/web/src/banneret/useEnterpriseFeed.ts:60-62].
- Presets are `company` and `community`; they share one wire format [docs/banneret/relay-v1/README.md:757].

### Rooms, desks and the hallway

- A room is a board. A session goes to the first board, in board order, that holds its task; it matches by task id,
  or by branch and project key [docs/banneret/relay-v1/README.md:770-772].
- A session that matches no board is in the **hallway** [docs/banneret/relay-v1/README.md:768].
- A desk belongs to a person with a claim or an agent in that room
  [docs/banneret/relay-v1/README.md:772] [apps/web/src/banneret/offices/OfficeViews.tsx:218-230].
- A person is drawn seated only while their presence is available or focusing
  [apps/web/src/banneret/offices/office/TeamOffice.tsx:144].
- A person's own room choice (`seatBoard`) wins when they have a desk there; otherwise the first room in board order
  [apps/web/src/banneret/offices/OfficeViews.tsx:379-384] [docs/banneret/relay-v1/README.md:789].

### Agent states

Each top-level agent (one with no parent thread) is counted once, with the most urgent state among it and its
subagents: waiting, not heard from, working, idle, stopped [docs/banneret/relay-v1/README.md:773-776]. A subagent
waiting on permission makes its parent count as waiting.

| State          | Enter                                              | Leave                                          | Source                                     |
| -------------- | -------------------------------------------------- | ---------------------------------------------- | ------------------------------------------ |
| Working        | heartbeat says working                             | next heartbeat                                 | [docs/banneret/relay-v1/README.md:803-805] |
| Waiting        | running and waiting for a permission or a question | answered                                       | [docs/banneret/relay-v1/README.md:803]     |
| Idle           | running, any other wait                            | next heartbeat                                 | same                                       |
| Not heard from | no heartbeat for 90 s                              | heartbeat; dropped after 24 h or on revocation | [docs/banneret/relay-v1/README.md:804]     |
| Stopped        | session ended                                      | dropped after 3,600 s                          | [docs/banneret/relay-v1/README.md:802]     |

The reason a stopped agent stopped (e.g. a usage limit) is shown only when its owner turns on `shareUsage`; it is
off by default [apps/web/src/banneret/offices/OfficeSettings.tsx:112-118, 146-164]. `since` changes when the state
changes. Office robots use these sprites: working, idle, stopped, usage-limit, waiting-on-you (viewer's own),
waiting-on-someone-else, not-heard-from [apps/web/src/banneret/offices/office/layout.ts:60-70]. Labels in the
filters: Working, Waiting, Idle, Not heard from, Stopped [apps/web/src/banneret/offices/DeskDetails.tsx:19-26].

### Presence and status

Presence is self-set. The relay stores `off`, `available`, `focusing` or `away` and a status line of at most 80
UTF-8 bytes; person objects carry no timestamps [docs/banneret/relay-v1/README.md:791-792]
[relay internal/hub/store/relay_team.go:15].

| Event                                      | Stored result                                                             | Source                                     |
| ------------------------------------------ | ------------------------------------------------------------------------- | ------------------------------------------ |
| New person or store wipe                   | off, empty status, no chosen room                                         | [docs/banneret/relay-v1/README.md:783-789] |
| `PUT /team/me`                             | only the supplied fields change; null clears; `team.changed` is broadcast | same                                       |
| Hub closes, machine sleeps, relay restarts | values kept                                                               | same                                       |
| Chosen room gone, or no desk there         | first desk in board order shown; obsolete choice cleared on next edit     | same                                       |
| Person removed                             | row deleted                                                               | same                                       |

People set presence in **My office** (Office view) or **My presence…** in the workspace switcher
[docs/banneret/enterprise.md:229-233]. In a company preset, opening the Hub while Away or Off shows a private
"You're shown as Away. Change?" reminder [apps/web/src/banneret/offices/OfficeSettings.tsx:234-283].

### Sharing per machine

Each heartbeat carries the machine's sharing choice: `hidden`, `agents_only` or `agents_and_name`; missing means
hidden [docs/banneret/relay-v1/README.md:797-801]. Hidden machines add no sessions. Only `agents_and_name` lists the
machine name; otherwise claims show `<login>/private`. The Hub's default is `agents_only` for a company and `hidden`
for a community [apps/web/src/banneret/offices/OfficeSettings.tsx:113-118].

### Meeting link

- An office link and one link per room [docs/banneret/relay-v1/README.md:793-795].
- Set with `PUT /team/office` or `PUT /team/rooms/{board}`; HTTPS only, no credentials, at most 300 bytes; never
  fetched; both writes emit `team.rooms_changed` [relay internal/hub/enrolment/team_routes.go:50-97, 278].
- Changing a link needs `relay.admin`; others get 403 "Only relay administrators can change meeting links."
  [relay internal/hub/enrolment/team_routes.go:59-62].
- "Meeting link" opens in the system browser on the desktop app [apps/web/src/banneret/offices/Meeting.tsx:4-23].

### Shipped views (current layout)

| View            | What it draws                                                                                                                                     | Source                                                                                                                                                                 |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Floor (default) | A collapsed "Hallway" and one collapsible card per room: "N desks · N active", room channel, meeting link; up to 12 desks per room, then "N more" | [apps/web/src/banneret/offices/OfficeViews.tsx:106-167, 169-296, 532-569]                                                                                              |
| List            | A virtual list, 48 px rows, 25 rows drawn: name, Message, presence, status, claims, agent activity, agent counts                                  | [apps/web/src/banneret/offices/OfficeViews.tsx:496-530]                                                                                                                |
| Office          | A pannable canvas: rooms packed in a square grid, zoom steps 25 %, 50 %, 100 %, starting at 100 %; up to 12 desks per room                        | [apps/web/src/banneret/offices/office/camera.ts:1-30] [apps/web/src/banneret/offices/office/layout.ts:26-30] [apps/web/src/banneret/offices/office/TeamOffice.tsx:418] |

The choice is kept per workspace under `banneret.team.view.<workspace>`; reduced motion or forced colours never open
the Office from the saved choice (Floor shows instead; a saved List stays List)
[apps/web/src/banneret/offices/OfficeViews.tsx:318-324]. Filters (find a person, boards, agent states,
presence) live in the URL [apps/web/src/banneret/offices/OfficeViews.tsx:305-316, 445-475].

## Interactions

| Call or event                                                                                | Shape                                                                | Source                                                                                                |
| -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Snapshot `team`, `team.people`, `team.room.<board>`, `team.hallway`                          | 50 boards / 64 KiB; 500 people / 160 KiB; 300 sessions / 96 KiB each | [docs/banneret/relay-v1/README.md:760-768]                                                            |
| `GET /team/people`, `/team/rooms/{board}/sessions`, `/team/hallway/sessions`, `/team/agents` | cursor, `limit` 1–100 (default 100)                                  | [docs/banneret/relay-v1/README.md:778-782]                                                            |
| `GET /team/heartbeats?sessions=a,b`                                                          | at most 50 ids; read every 15 s only while visible                   | [docs/banneret/relay-v1/README.md:805-806]                                                            |
| `PUT /team/me`                                                                               | `{presence?, status?, seatBoard?}`                                   | [relay internal/hub/enrolment/server.go:205] [docs/banneret/relay-v1/examples/team-presence.json]     |
| `PUT /team/office`, `PUT /team/rooms/{board}`                                                | `{meetingUrl}`                                                       | [relay internal/hub/enrolment/server.go:206-207]                                                      |
| `team.changed`, `team.rooms_changed`                                                         | live only, no replay id                                              | [docs/banneret/relay-v1/README.md:786, 795] [docs/banneret/relay-v1/examples/event-team-changed.json] |

## Mechanism and shipped defaults

| Setting or rule                                     | Kind                 | Shipped value                             | Where it is set                         | Source                                                                                           |
| --------------------------------------------------- | -------------------- | ----------------------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Team flags presence, status, sharing, meeting links | mechanism            | all four always sent                      | relay code                              | [relay internal/hub/enrolment/server.go:311-314]                                                 |
| Preset                                              | default              | `company`                                 | `team.preset` in `hub.json`             | [relay internal/hub/enrolment/machines.go:257-261] [relay internal/hub/config/config.go:386-387] |
| Default sharing                                     | default              | agents only (company), hidden (community) | Hub, from preset                        | [apps/web/src/banneret/offices/OfficeSettings.tsx:113-118]                                       |
| Share stopped-agent reason                          | privacy, default off | off                                       | per machine                             | [apps/web/src/banneret/offices/OfficeSettings.tsx:116]                                           |
| Not heard from after                                | safety               | 90 s                                      | relay                                   | [relay internal/hub/store/relay_team.go:18]                                                      |
| Keep stopped agents                                 | fixed in code        | 3,600 s                                   | relay capabilities `stoppedKeptSeconds` | [docs/banneret/relay-v1/README.md:757, 802]                                                      |
| Status line                                         | safety               | 80 bytes                                  | relay                                   | [docs/banneret/relay-v1/README.md:791]                                                           |
| Meeting link                                        | safety               | https, 300 bytes, no credentials          | relay                                   | [relay internal/hub/enrolment/team_routes.go:63-74]                                              |
| Who edits meeting links                             | mechanism            | `relay.admin` permission                  | relay roles                             | [relay internal/hub/enrolment/team_routes.go:59]                                                 |
| Presence values                                     | mechanism            | closed set off/available/focusing/away    | relay store                             | [relay internal/hub/store/relay_team.go:15]                                                      |

## Known gaps

- Three views and filters on a one-person company; Floor is the default; the Office starts at 100 % in a corner; "0 desks" empty text; meeting link shown at office level and per room; no person side panel; person size does not reflect agents. → [PRD-UI-team-and-office-redesign](../prd/PRD-UI-team-and-office-redesign.md).
- The four office features are always on: a relay cannot turn them off, and a new relay does not start with them off. → [PRD-UI-team-and-office-redesign](../prd/PRD-UI-team-and-office-redesign.md) R10.
- The preset name decides default sharing, the presence reminder and machine visibility. → no PRD.
- `docs/banneret/enterprise.md:232` and `docs/banneret/relay-v1/README.md:793` name a role as the editor of meeting links; the code checks the `relay.admin` permission.
- The stopped-agent keep time is fixed in code (`TeamStoppedFor`) [relay internal/hub/store/relay_team.go:17].

## Decisions

- [UI-01 No tracking of human activity](../decisions/UI-01-no-human-activity-tracking.md)
- [UI-02 A drawn office with a simple view, rooms from boards, a meeting link and no calls](../decisions/UI-02-office-rooms-meeting-link.md)
