# Boards and maps

**Status:** Approved · 2026-12-01

> Reflects fork `dc78f29f` (0.1.1307) and relay `1b83753c`. Map = shipped and approved.

## What it is

A **board** shows a company's tasks in columns, with a status mark and the claim on each card. The relay's
configuration lists the boards; the Hub never discovers them. The relay computes every column, status and claim;
the Hub only draws them.

A **map** (the build map) shows planned work in stages, with what each item rests on. It is built from a
machine-readable **stage plan** file. The plan carries structure only; each item's status comes from its task on
the tracker. A relay with no plan configured offers no map.

The relay writes immutable snapshot files for boards and maps ([relay](relay.md)). The Hub overlays the live agent
activity used by [Working now](today-and-needs-you.md#where-each-block-comes-from). The Agent at work figure counts
each active thread once, including threads without a task. A task ring comes from a matching thread issue link or
relay activity. A task with relay activity outside the Hub's known hosts adds one to the figure when that
task is shown. Activity from a known host follows that host's current report and clears on disconnect
[apps/web/src/banneret/agentActivity.logic.ts]. Tasks and claims are described in
[tasks and leases](tasks-and-leases.md).

## Parts

| Part                                         | Lives in                                    | What it does                                               | Source                                                                                                                                                                      |
| -------------------------------------------- | ------------------------------------------- | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Board config                                 | relay `hub.json` `boards[]`, `board` clocks | Board list, sources, mode                                  | [relay internal/hub/config/config.go:193-237]                                                                                                                               |
| Work reader (GitHub adapter)                 | relay                                       | Polls issues, PRs, comments, checks; folds claims          | [relay internal/hub/source/github/poll_work.go:561-670]                                                                                                                     |
| Column placement                             | relay                                       | Free, Taken, Validating, Stuck, Shipped                    | [relay internal/hub/board/board.go:178-197], [relay internal/hub/enrolment/board.go:242-276]                                                                                |
| Status rows                                  | relay                                       | First-match status per card                                | [relay internal/hub/enrolment/board.go:126-171]                                                                                                                             |
| Board file builder                           | relay                                       | Splits cards per configured board, caps                    | [relay internal/hub/relayviews/board.go:91-115], [relay internal/hub/enrolment/board.go:375-436]                                                                            |
| Stage plan source                            | relay                                       | Reads plan files from repositories or local paths          | [relay internal/hub/relayviews/stageplan.go:19-33], [relay internal/hub/enrolment/map.go:52-64]                                                                             |
| Map builder                                  | relay                                       | Joins plan items to card statuses, propagates blocked      | [relay internal/hub/enrolment/map.go:186-258]                                                                                                                               |
| Board page, card menu, filters, board choice | web                                         | Draws boards; filters in the URL; last board per workspace | [apps/web/src/banneret/BoardPage.tsx], [apps/web/src/banneret/boards.logic.ts:18-68], [apps/web/src/banneret/boardChoice.ts:1-34]                                           |
| Status words                                 | web                                         | Marks and words for each status                            | [apps/web/src/banneret/board.logic.ts:17-35]                                                                                                                                |
| Map page and views                           | web                                         | List, Stages, Neighbourhood                                | [apps/web/src/banneret/MapPage.tsx], [apps/web/src/banneret/MapStagesView.tsx], [apps/web/src/banneret/MapNeighbourhoodView.tsx], [apps/web/src/banneret/mapGraph.logic.ts] |
| Stage plan schema                            | fork docs                                   | Public JSON Schema 2020-12                                 | [docs/banneret/relay-v1/stage-plan.schema.json]                                                                                                                             |

## Behaviour

### Boards: advertisement and configuration

- A relay that serves boards advertises `{kind:"board", version:2, flags:["leases","boards"]}`, plus `checked`
  when it applies the sign-off rule. A Hub reads no board without it [docs/banneret/relay-v1/README.md:405-410].
- The snapshot names `boards` (the index) and one `board.<id>` file per board
  [docs/banneret/relay-v1/README.md:412-418].
- Config `boards[]`: each `{id, title, mode, source{kind, repos?, labels?, url?}}`
  [relay internal/hub/config/config.go:198-213]. Validation [relay internal/hub/config/config.go:244-285]:

| Field           | Rule                                               |
| --------------- | -------------------------------------------------- |
| `id`            | `^[A-Za-z0-9_-]{1,64}$`, unique                    |
| `title`         | 1–60 characters                                    |
| `mode`          | `dev` or `status`                                  |
| `source.kind`   | `filter` with `dev`, or `project` with either mode |
| `source.repos`  | each one of the relay's `repos`                    |
| `source.labels` | at most 100, each one line of 1–100 characters     |
| `source.url`    | https, ≤ 2,048                                     |
| board count     | ≤ 50                                               |

- No `boards` configured means one default board: `dev`, "Development", mode `dev`, a filter with no repositories
  and no labels [relay internal/hub/config/config.go:215-218].
- **Filter source:** a card is on a board when its repository is in `repos` (any, when empty) and it carries one of
  `labels` (any, when empty) [relay internal/hub/config/config.go:228-237]. A task on two boards is one card
  computed once [relay internal/hub/relayviews/board.go:88-115].
- `mode` and `source.kind` are open tokens in the contract. A client draws an unknown mode as plain columns
  [docs/banneret/relay-v1/README.md:420-423]. The flag `status_columns` enables project metadata and write actions. Without it, the Hub draws the board as plain columns. The Hub and
  fake relay support it. Live relays advertise it when they implement configured project sources.
  [docs/banneret/relay-v1/README.md, "Project sources"].

### Tracker project boards

- The relay scopes the index, counts and board files to the viewer's project and repository access. Search draws
  from those same files. Team sessions and their counts follow card scope. Presence events include a seat only
  for viewers who can see its board. Repository grants use the project tracker host and repository path.
  Draft references identify the project and item. Drafts carry an empty PR list and contribute no items to
  Today's Shipped block. A conversion target is visible only to viewers who can access its repository on that host.
- The board picker is searchable and takes keyboard input. It sits in the empty state when a project has no
  visible cards. Status options appear in the tracker's order and empty columns collapse. A development board
  shows the tracker status on the card. Project cards show the supplied assignee and due date.
- Take on a draft requires a visible conversion target. The confirmation names the repository, tracker login and
  machine. The selected machine converts the draft in place and takes the resulting issue. Retrying resolves the
  same item, so it can resume after the issue already exists. Existing issues use the company task owner’s
  claim path when one is configured. A task owner must support draft conversion to offer it.
- Project draft conversion, mapped lease actions and status retries require Boards, Tasks and leases, and
  Provider integrations to be on for that workspace. Company locks apply to those switches.
- Take and Release use the existing claim path and release reasons. A board can map either action to a tracker
  status. Both writes use the selected machine's verified tracker login. The card follows the status from the
  refreshed snapshot.
- Agent decision. If a mapped status write fails, the claim or release stands. The machine saves the outcome for
  that company, member and project item. The board, task panel, Needs you and agent tools offer Retry for the
  status alone. Retry checks that the same claim or release and mapping still apply. The machine orders status
  writes with lease changes for the same issue. When a remote lease change overlaps a status write, it checks
  the lease again and applies the current generation’s mapped status. If the follow-up read fails, the machine
  retains the need to reconcile. The next successful read resolves Retry to the current lease generation and
  mapped status.
  [docs/banneret/relay-v1/README.md, "Project sources"].

### Board files and limits

| Item                 | Limit | Source                                     |
| -------------------- | ----- | ------------------------------------------ |
| Boards in the index  | 50    | [docs/banneret/relay-v1/README.md:415-416] |
| Cards per board file | 1,000 | [docs/banneret/relay-v1/README.md:417]     |
| Columns per board    | 51    | [docs/banneret/relay-v1/README.md:428]     |

- Index entry: `{id, title, mode, source{kind, url?}, counts{<columnId>: n}}`
  [relay internal/hub/enrolment/board.go:408-418].
- Card: `{task, kind, column, status, statusWhy, lease?, lastRelease?, assignees[], prs[], restsOn[]}`. Each PR is
  `{number, url, state, checks?{state}, baseBranch, approvals, canApprove, youCanApprove}`
  [docs/banneret/relay-v1/README.md:432-453].
- A failed source gives one `not_measured` board per configured board, with the five columns and no cards, never
  a failed snapshot [relay internal/hub/enrolment/board.go:375-399].
- The board shows only what the viewer's role may see ([roles](roles-and-permissions.md))
  [relay internal/hub/enrolment/scope.go:61-142].

### Columns on a `dev` board

Columns in order: `free` Free, `taken` Taken, `validating` Validating, `stuck` Stuck, `shipped` Shipped
[relay internal/hub/enrolment/board.go:46-50]. Placement, first match
[relay internal/hub/board/board.go:178-197], [relay internal/hub/enrolment/board.go:242-260]:

| Rule                                                                                                                                                                                                                             | Column     |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| A claim is quiet (`stale`) or `expired`; a Today stuck rule names the task or its PR; or the claim is in conflict, incomplete or unreadable; or a work fact is unreadable; or a live session has no recent hand-off note (below) | Stuck      |
| A linked PR merged in the last 7 days and counts as live                                                                                                                                                                         | Shipped    |
| An open PR that is not a draft and not labelled `paused`                                                                                                                                                                         | Validating |
| A claim or any assignee                                                                                                                                                                                                          | Taken      |
| Otherwise                                                                                                                                                                                                                        | Free       |

- An assigned card without a claim shows "assigned · not claimed"; anyone may still take it
  [docs/banneret/enterprise.md:122-123].
- The hand-off-note rule: a session active in the last 30 minutes whose task note is missing or older than 45
  minutes puts the card in Stuck [relay internal/hub/board/board.go:179].
- Card order follows a pinned queue, then oldest first [relay internal/hub/board/board.go:160-176].

### Status rows

First match wins [docs/banneret/relay-v1/README.md:455-474], [relay internal/hub/enrolment/board.go:126-171]:

| Mark | `status`     | Word             | When                                                                                         |
| ---- | ------------ | ---------------- | -------------------------------------------------------------------------------------------- |
| †    | `ruled_dead` | ruled dead       | Issue closed as not planned                                                                  |
| ●    | `checked`    | checked          | A valid sign-off label (below) and a merged PR                                               |
| ✕    | `sent_back`  | sent back        | Reopened after a merge; changes requested on an open PR; every linked PR closed unmerged     |
| ◆    | `needs_you`  | needs you        | A `needs:<person>` or `blocked` label; failing required checks on an open PR; claim conflict |
| ⊘    | `blocked`    | blocked          | A task it rests on is `needs_you`, `sent_back`, `ruled_dead` or `blocked`                    |
| ◐    | `built`      | built, unchecked | Any linked PR merged, or closed as completed                                                 |
| ○    | `planned`    | planned          | None of the above                                                                            |

On the live GitHub board, `ruled_dead`, `checked` and `built` from a closed issue never fire: the board reads
open issues only and no sign-off facts [relay internal/hub/relayviews/board.go:303-305]. Map items without a card
do get `ruled_dead` and `built` from the closed issue [relay internal/hub/enrolment/map.go:239-244].

- `blocked` is applied after every card's own status, dependencies first; a cycle is cut where it closes
  [relay internal/hub/enrolment/board.go:178-221].
- A card's `restsOn` comes from the stage plan: a card rests on the tasks of the items its own plan item rests
  on. Without a good plan read, cards rest on nothing [relay internal/hub/relayviews/board.go:327-362].
- `status` is open; a client shows an unknown one under a neutral mark [apps/web/src/banneret/board.logic.ts:29-35].

### Stuck reasons

Today's stuck block lists one item per task and owner, with every rule that applies, in this order: `dev_red`,
`check_failed`, `deploy_failed`, `watched_job_down`, `unreviewed`, `claim_quiet`, `checks_queued`
[docs/banneret/relay-v1/README.md:221-251]. Thresholds [relay internal/hub/source/github/rules.go:5-9],
[relay internal/hub/contract/types.go:258-266]. `deploy_failed` and `claim_quiet` are reserved in the contract; no source produces them.
`watched_job_down` appears only when the relay has a host health source with watched jobs
[relay internal/hub/source/host/provider.go:142-151].

| Rule            | Fires when                                                                       |
| --------------- | -------------------------------------------------------------------------------- |
| `check_failed`  | a required check failed over 1 h on an open PR                                   |
| `unreviewed`    | a ready PR is unreviewed over 12 h                                               |
| `checks_queued` | checks queued over 30 min                                                        |
| `dev_red`       | newest required run on the `dev` branch failed, or an open `merge-blocker` issue |
| `claim_quiet`   | the claim is quiet (lease clocks)                                                |

Today's display of stuck items is in [today and needs you](today-and-needs-you.md).

### Checked (sign-off)

- Contract rule: the latest `checked` label counts only when someone with the sign-off permission added it, after a
  linked PR merged with green checks [docs/banneret/relay-v1/README.md:874-880], [relay internal/hub/enrolment/board.go:83-104].
- The live GitHub board does not apply it (`AppliesChecked` false) [relay internal/hub/relayviews/board.go:303-305].

### The Board page

- With more than one board, a selector picks one and shows each board's size. The URL's `board` wins; otherwise
  the board last chosen in this workspace (this browser only); otherwise the first
  [apps/web/src/banneret/boards.logic.ts:53-68], [apps/web/src/banneret/boardChoice.ts:1-34].
- Filters (text, Repo, Person, Status) live in the page address [apps/web/src/banneret/boards.logic.ts:18-51,
  107-122]. **Mine** shows the viewer's held or assigned tasks and expired claims
  [docs/banneret/enterprise.md:125-128].
- `/` searches every board's cards, the map's items and the feed, 20 of each, from the snapshot alone
  [apps/web/src/banneret/boards.logic.ts:169-223].
- An empty column shrinks to a strip with its name and 0 [docs/banneret/enterprise.md:120-121].

### Maps: the stage plan

- A multi-map relay uses the ordered `stagePlans` list defined in the snapshot contract. A single-map relay uses
  `stagePlan {source, repo?, path}`. `knowledge` reads `path` in `repo` (one of `repos`) at its default
  branch through the relay's read-only repository access; `file` reads an absolute local path. Absent means no map
  [relay internal/hub/config/config.go:188-189, 323-329, 490-515].
- Plan file: `{version: 1, generatedAt, source?, stages[{id, title, order}], items[{id, stageId, title,
  restsOn?, task?{tracker, host?, scope, key}}]}`. Unknown fields are refused
  [docs/banneret/relay-v1/README.md:713-738].
- Limits: ids `^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$`; titles ≤ 200; ≤ 100 stages; ≤ 2,000 items; ≤ 100 rests-on per
  item; file ≤ 1 MiB [docs/banneret/relay-v1/stage-plan.schema.json:21-85],
  [relay internal/hub/enrolment/map.go:57-62; relay internal/hub/github/contents.go:11, 26].
- Validation beyond the schema: unique stage and item ids, every `stageId` names a stage, every `restsOn` entry
  names another item in this or another indexed plan, no cycle across the graph. A failing plan is never partly used [docs/banneret/relay-v1/README.md:740-743].

### Map state

| Situation                              | Section              | `map.state`                                              |
| -------------------------------------- | -------------------- | -------------------------------------------------------- |
| No plan configured                     | omitted, no head key | none                                                     |
| First read not finished                | present              | `not_measured`, `never_read`                             |
| File cannot be read                    | present              | `not_measured`, `unreachable`                            |
| Plan breaks a rule                     | present              | `not_measured`, `malformed`, detail names the first rule |
| An item's issue not read yet or failed | present              | `partial`, `tracker_issues`                              |
| Valid                                  | present              | `ok`                                                     |

Source: [relay internal/hub/enrolment/map.go:20-31, 188-243]. A viewer whose role hides work sees only items whose
task is on a card they can see, and a generic "invalid" detail [relay internal/hub/enrolment/scope.go:199-211],
[relay internal/hub/enrolment/map.go:203-213].

### Map status

1. An item with a board card takes the card's status; a card blocked by the board's own rests-on row counts as
   `built` or `planned`. Without a card, the issue's state: completed `built`, not planned `ruled_dead`, open
   `planned`. Without a task: `planned`.
2. `blockedBy` lists the item's direct `restsOn` entries whose final status is blocking.
3. A `built` or `planned` item with any `blockedBy` becomes `blocked`, naming the first one. Higher statuses keep
   their status and still list `blockedBy`.
4. Applied dependencies first, so blocked spreads one step at a time; each item names only its direct blocker.
5. `needs_you` on the map comes only from the item's own task.

Source: [docs/banneret/relay-v1/README.md:684-703], [relay internal/hub/enrolment/map.go:245-258].

### The Map page

- Views: **List** (stages on a progress line), **Stages** (bubbles, lines join dependent stages, amber while
  blocking) and **Neighbourhood** (one item, two steps of rests-on each way; only when the relay offers
  `rests_on`) [docs/banneret/enterprise.md:183-208], [apps/web/src/banneret/MapPage.tsx:362-374].
- When the map section advertises `multi_map`, the Hub reads `maps` and `map.<id>` for each indexed plan.
  See [the snapshot and configuration contract](../../banneret/relay-v1/README.md#several-build-maps).
  A relay without this flag uses the single `map` file. The relay applies the same board and repository
  scope to the index and per-plan files. Only members with access to all boards and no repository
  restriction see local plans.
- With two or more plans, the header shows a searchable build plan picker in relay order. Each option has an
  accessible OK, Broken or Partial marker, and the closed picker announces the selected plan's health.
  A link naming a plan selects it. Otherwise the page uses the last
  plan picked in this workspace in this browser, then the first plan if the saved choice is missing.
- A broken plan shows its diagnostic in place of its items. An unreadable snapshot file keeps its plan in
  the picker with a notice. A partial plan keeps its available items and explains what could not be read,
  including when it has no available items.
- An empty index shows **Set up a plan**, with the schema, example and relay settings.
- A cross-plan blocker appears as **Blocked by [item] · [plan]** on the item. In Neighbourhood, choosing that
  dependency opens the other plan centred on the prerequisite and remembers the plan for this workspace.
- Each **Rests on** link in the Task panel opens the prerequisite in the first readable map that contains it,
  even when the displayed task has no map item.
- A relay without the map section shows "<company> does not offer a build map."; a valid empty plan shows "This
  relay has no build plan yet."

### Snapshot reads

The Hub reads the board, build map and activity from the active workspace’s signed snapshot. A failed
file affects only the surface that needs it. The optional live-work file adds activity markers to cards and
map items. When that file is unavailable, the board and map keep their published status and omit the markers.
**Retry** waits for the active workspace’s snapshot reader to fetch the current head and any changed or unread
files. An explicit Retry fetches the head even when there are no open snapshot sections. A successful read clears
this machine’s connection warning. A Retry queued during a read completes after the following read publishes its
result. Changing enrolment ends the outstanding Retry. Regular reads revalidate the cached head and retry unread
files.

## Interactions

| Contract                                                | Where                                                                                        |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `SnapshotBoards`, `SnapshotBoard`, `BoardCard`          | [docs/banneret/relay-v1/openapi.yaml]; [docs/banneret/relay-v1/README.md:412-453]            |
| `SnapshotMap`                                           | [docs/banneret/relay-v1/README.md:663-682]                                                   |
| Stage plan file                                         | [docs/banneret/relay-v1/stage-plan.schema.json]; example `relay-v1/examples/stage-plan.json` |
| Team rooms are boards                                   | [team and office](team-and-office.md); [docs/banneret/relay-v1/README.md:785-786]            |
| Board → task-thread channel (`chat.boards`)             | [chat](chat.md); [relay internal/hub/config/config.go:353-371]                               |
| Plugin boards (`tasks_list_boards`, `tasks_list_tasks`) | [docs/banneret/plugins.md:89-99]                                                             |

## Mechanism and shipped defaults

| Setting or rule                  | Kind                 | Shipped value                                       | Where it is set                        | Source                                                                                               |
| -------------------------------- | -------------------- | --------------------------------------------------- | -------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Board list                       | mechanism            | one `dev` board with every task                     | `hub.json` `boards`                    | [relay internal/hub/config/config.go:215-218]                                                        |
| Board source kinds               | mechanism            | `filter` or `project`                               | code                                   | [relay internal/hub/config/config.go:262-264]                                                        |
| Board modes                      | mechanism            | `dev` or `status`                                   | code                                   | [relay internal/hub/config/config.go:259-261]                                                        |
| Which issues are tasks           | default (hard-coded) | issues labelled `delivery`                          | code                                   | [relay internal/hub/source/github/poll_work.go:608, 620, 654]                                        |
| Columns and placement            | default (hard-coded) | five columns, table above                           | code                                   | [relay internal/hub/board/board.go:178-197]                                                          |
| Shipped window                   | default (hard-coded) | 7 days                                              | code                                   | [relay internal/hub/board/board.go:124]                                                              |
| Hand-off-note stuck rule         | default (hard-coded) | 30 min activity / 45 min note                       | code                                   | [relay internal/hub/board/board.go:179]                                                              |
| Status rows and labels           | default (hard-coded) | table above; `needs:*`, `blocked`, `checked` labels | code                                   | [relay internal/hub/enrolment/board.go:141-171], [relay internal/hub/relayviews/board.go:316-321]    |
| Stuck thresholds                 | default (hard-coded) | 1 h / 12 h / 30 min                                 | code                                   | [relay internal/hub/source/github/rules.go:5-9]                                                      |
| Integration branch for `dev_red` | default (hard-coded) | `dev`                                               | code                                   | [relay internal/hub/source/github/poll_checks.go:23]                                                 |
| Branch-to-task link              | default (hard-coded) | `work/<n>-<slug>`; `delivery:` keyword              | code                                   | [relay internal/hub/relayviews/board.go:48], [relay internal/hub/source/github/poll_work.go:545-560] |
| Stage plan                       | mechanism            | none (no map)                                       | `hub.json` `stagePlan` or `stagePlans` | [relay internal/hub/config/config.go:188-189]                                                        |
| Plan size                        | safety               | 1 MiB, 2,000 items                                  | code, schema                           | [relay internal/hub/enrolment/map.go:57-62; relay internal/hub/github/contents.go:11, 26]            |
| Board, card, column caps         | safety               | 50 / 1,000 / 51                                     | contract                               | [docs/banneret/relay-v1/README.md:415-428]                                                           |

## Known gaps

- Only issues labelled `delivery` become tasks; the `dev` integration branch, the `merge-blocker` label, the
  `work/<n>-<slug>` branch link, columns, status rows, stuck rules and thresholds are code →
  [PRD-TASK-configurable-board-and-lease-rules](../prd/PRD-TASK-configurable-board-and-lease-rules.md).
- Live relay support for configured projects is pending →
  [PRD-TASK-project-board-source](../prd/PRD-TASK-project-board-source.md).
- Several plans require a relay that advertises `multi_map`. The fake relay implements this contract.
- The live board never applies `checked`, and never shows `ruled_dead` or closed-as-completed `built`, because it
  reads open issues only →
  [PRD-TASK-configurable-board-and-lease-rules](../prd/PRD-TASK-configurable-board-and-lease-rules.md) R10
  (applying Checked); reading closed issues → no PRD.
- Stuck rules `deploy_failed` and `claim_quiet` are in the contract but nothing produces them → no PRD.
- The fork guide says "A board has five columns" for every board; true only for mode `dev` → no PRD.

## Decisions

- [TASK-03 Boards come from relay configuration](../decisions/TASK-03-boards-from-configuration.md)
- [TASK-04 Build maps come from plan files](../decisions/TASK-04-build-maps-from-plan-files.md)
- [TASK-01 The tracker is the work record](../decisions/TASK-01-tracker-is-the-work-record.md)
