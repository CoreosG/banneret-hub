# PRD-UI: Today shows the right data in plain words

## Status

Pending approval. Not built.

## Current behaviour (the known gap)

1. **Working now lists stopped agents.** The relay adds every live session to Working now and maps every state
   other than working, waiting, idle, uncertain and not heard from to `stopped`
   [relay internal/hub/relayviews/relayviews.go:259-271, 316-327]. Idle sessions are also listed. The row is titled
   by the task, else the **branch** ("master") [apps/web/src/banneret/TodayRows.tsx:338-341]. The row has no time,
   because the contract's working item carries none
   [relay internal/hub/contract/relay-v1/types.go:382-389].
2. **Health tiles show raw source ids.** Each tile prints a second line "<source> · <kind>", e.g.
   "github_checks · relay" [apps/web/src/banneret/ui/HealthTile.tsx:32-36]; an alarm prints its `sourceId`
   [apps/web/src/banneret/TodayRows.tsx:447]; a not-measured tile is labelled with the humanized source id
   [apps/web/src/banneret/TodayPage.tsx:206].
3. **Stuck lists old items without bound.** Every stuck item up to 20 is listed, whatever its age or board
   [relay internal/hub/enrolment/needs.go:435-441].

## Requirements

**Working now**

- **R1.** Working now lists only agents that are working or waiting on a person. The relay leaves out idle,
  stopped and not-heard-from sessions from this block. (Team still shows them.)
- **R2.** A row's title is, in order: the task title; else the thread's own title when this app holds that thread
  (read locally from the deep link, never sent by the relay); else "Agent session on <machine label>". A branch name
  is never the title. (Agent decision, pending approval for the last fallback.)
- **R3.** Each row shows how long the agent has been in its state ("working · 4 min"). The contract's working item
  gains an optional `since` (UTC), the time the agent entered its state. It is an agent fact, allowed under
  [UI-01](../decisions/UI-01-no-human-activity-tracking.md).

**Health**

- **R4.** A health tile shows: the source's display name, the state word, the summary, and "checked <time> ago" or
  "Not checked yet". It never shows a source id or kind.
- **R5.** A health source in `hub.json` gains an optional `label` (plain words, at most 80 characters). Tiles,
  alarms and not-measured lines use it; without one, the Hub shows the humanized id. (Agent decision, pending approval.)

**Stuck**

- **R6.** Stuck items older than a cutoff fold into one line "N older items" that expands in place. The cutoff is
  a relay setting. The mechanism holds no value. The shipped default template sets 7 days; it is enabled out of the
  box and a company may replace it or switch it off. (Agent decision, pending approval for the value.)
- **R7.** When the company has more than one board, Stuck offers a board filter in its section header; with one
  board it offers none.

**Empty blocks**

- **R8.** (Removed: already ships; see [map/today-and-needs-you.md](../map/today-and-needs-you.md) "Block states".)

## Acceptance criteria

1. With one working, one waiting, one idle and one stopped session, Working now lists two rows.
2. A session with a task shows the task title; one without a task, on a thread this app holds, shows the thread
   title; one without either shows "Agent session on <machine>". No row shows a branch name.
3. Each Working now row shows a duration that changes when the agent changes state.
4. No Today text contains `github_checks`, `host_snapshot`, `relay` as a kind, or any configured source id.
5. A health source with `label: "CI queue"` shows "CI queue" on its tile and on its alarms.
6. With the shipped default template, a stuck item 10 days old sits under "1 older item"; with the cutoff switched
   off, it is listed.
7. With two boards, the Stuck filter lists both; with one, no filter shows.
8. Today's layout cases pass at all six viewport sizes.

## Mechanism vs default

- Mechanism: the working-state filter, `since`, the source `label`, the stuck cutoff and board filter.
- Default: the mechanism holds no stuck cutoff value. The shipped default template sets 7 days; it is enabled out
  of the box and a company may replace it or switch it off.

## Out of scope

- Which health lines the relay emits on its own (the fixed host and GitHub lines): PRD-PLUG-neutral-1-provider-seams.
- Which stuck rules exist and their timers: TASK, [PRD-TASK-configurable-board-and-lease-rules](PRD-TASK-configurable-board-and-lease-rules.md).

## Open points

- Whether "waiting" means only waiting on the viewer or on anyone. Agent decision, pending approval: on anyone, as the relay state
  `waiting` means today [docs/banneret/relay-v1/README.md:803].

## Folds into

[map/today-and-needs-you.md](../map/today-and-needs-you.md).

## Sources

[relay internal/hub/relayviews/relayviews.go:259-327, 377-414]
[apps/web/src/banneret/TodayRows.tsx:333-378] [apps/web/src/banneret/ui/HealthTile.tsx:11-56]
