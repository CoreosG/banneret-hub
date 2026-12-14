# Tasks and leases

**Status:** Approved · 2026-12-01

> Reflects fork `dc78f29f` (0.1.1307) and relay `1b83753c`. Map = shipped and approved.
>
> The rows that name `no_model` cite fork `3435387e59`.

## What it is

A **task** is one entry that a board source returns: an issue, a pull request or a draft item on the company's
work tracker. The tracker is the only work record. The relay and the Hub keep no task database; they read the
tracker and derive everything else.

A **lease** (a "claim" in the UI) says who is working on a task. **Take** starts a lease and **Release** ends it,
with a reason. On the built-in tracker adapter, a lease is a protocol comment on the issue plus an assignee and a
claim label (`claimed` unless the company names another), all written on the person's own tracker login. The relay folds those facts into a lease state and
ages it with a heartbeat. When a company plugin owns tasks, Take and Release call that plugin instead.

Task chat lives on the relay, linked to the task through a **task thread** (see [chat](chat.md)). Decisions and
status stay on the tracker.

## Parts

| Part                                           | Lives in                                                                                            | What it does                                                                                                                                           | Source                                                                                                                                |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| Lease protocol and fold                        | contracts package (shared by Hub, fake relay, fixtures); relay `claims` package (line-by-line port) | Parses comment line 1; folds comments, assignees and labels into a lease                                                                               | [packages/contracts/src/leaseProtocol.ts:1-4], [relay internal/hub/claims/claims.go:1-5]                                              |
| Fold fixtures                                  | fork docs                                                                                           | 30 cases every reader must pass                                                                                                                        | [docs/banneret/relay-v1/fixtures/lease-fold/], [docs/banneret/relay-v1/README.md:589-595]                                             |
| `LeaseService`                                 | app server                                                                                          | Writes take, release, finish and withdraw on the tracker; one operation per task in memory                                                             | [apps/server/src/banneret/lease/LeaseService.ts:144-150]                                                                              |
| `LeaseTracker`, `CommentEdits`                 | app server                                                                                          | Reads the issue, comments, edit times; writes comments, assignees, labels, the configured pause label on PRs, through the driver of the task's tracker | [apps/server/src/banneret/lease/LeaseTracker.ts], [apps/server/src/banneret/lease/LeaseService.ts:182-190]                            |
| Provider leases                                | app server                                                                                          | Take and Release through a company plugin's `tasks_claim` / `tasks_release`                                                                            | [apps/server/src/banneret/sources/providerLeases.ts:1-4]                                                                              |
| Lease RPCs                                     | contracts + app server                                                                              | `leases.check`, `.take`, `.release`, `.finish`, `.withdraw`, `.orchestrator`, `.sandboxHandoff`                                                        | [packages/contracts/src/taskLeases.ts:12-20], [apps/server/src/banneret/lease/LeaseService.ts:975-1029]                               |
| Lease controls, release dialog, machine picker | web                                                                                                 | Buttons, release form, which machine writes                                                                                                            | [apps/web/src/banneret/LeaseControls.tsx], [apps/web/src/banneret/lease.logic.ts], [apps/web/src/banneret/leaseRoute.logic.ts:82-141] |
| Lease store                                    | web                                                                                                 | One in-memory entry per relay and task: checking, running, settled                                                                                     | [apps/web/src/banneret/leaseStore.ts:1-4, 148-150]                                                                                    |
| Task tab and dialog                            | web                                                                                                 | Shows one task; dialog when no thread holds a right panel                                                                                              | [apps/web/src/banneret/TaskPanel.tsx], [apps/web/src/banneret/TaskDialog.tsx:1-3], [apps/web/src/banneret/useOpenTask.ts:1-3]         |
| Board lease and heartbeat cache                | relay                                                                                               | Ages leases, keeps heartbeats per task and holder                                                                                                      | [relay internal/hub/enrolment/board.go:224-240, 278-359]                                                                              |
| Agent lease tools                              | app server (MCP)                                                                                    | `banneret_lease_check/_take/_release/_withdraw`                                                                                                        | [docs/banneret/agents.md:294-315]                                                                                                     |

## Behaviour

### What a task is

- A task has the shape `{id, title, ref{tracker, host, scope, key, url}, openedAt, closedAt}` everywhere in the
  contract: board cards, map items, task reads, feed and graveyard [docs/banneret/relay-v1/README.md:436-438].
- `id` is opaque and relay-wide. A task on two boards is the same task with the same lease
  [docs/banneret/relay-v1/README.md:420-423]. The GitHub adapter forms it as `<repo>-<number>`
  [relay internal/hub/relayviews/board.go:50].
- A card's `kind` is an open token: `issue`, `pull_request` or `draft` [docs/banneret/relay-v1/README.md:434-435].
- Which tracker entries become tasks is the board source's job (see [boards and maps](boards-and-maps.md)).

### The Task tab

- Opening a task shows its status, holder, open and close times, every linked pull request and its checks, its
  stage on the Map, its preview, who checked it, what it rests on and the last release with its note
  [docs/banneret/enterprise.md:249-253].
- Below that is the tracker's own issue thread and composer. Edits there are made on the tracker as the person
  [docs/banneret/enterprise.md:255-257].
- With a thread or draft open, a task opens as a `task` tab in that view's right panel. On a page without one
  (Board, Feed, Today, Map) it opens in the Task dialog [apps/web/src/banneret/useOpenTask.ts:1-3, 26-33].
- A Task tab stores only `{environmentId, relayOrigin, task{id, title, ref}}`, so it can title itself and link out
  before any relay read [apps/web/src/banneret/taskSurface.ts:4-16].
- The Hub reads a task from its `board.<id>` or `map` snapshot file. It calls `GET /tasks/{taskId}` only for other
  tasks. That call returns one board card plus optional `preview` and `checked`; an unknown or malformed id
  returns 404 `not_found` [docs/banneret/relay-v1/README.md:822-835].

### Lease protocol lines

Only line 1 of a comment counts, trimmed. The separator is `·` with one space on each side [docs/banneret/relay-v1/README.md:494-495].

| Line 1                                                              | Meaning                                | Rule                                                                                                                                   |
| ------------------------------------------------------------------- | -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `claim: <login>/<agent>` or `claim: <login>`                        | A take                                 | `<login>` must be the comment author. `<agent>` matches `[A-Za-z0-9._-]{1,64}` [relay internal/hub/claims/claims.go:144, 198-205, 316] |
| `release: <reason>[ · <text>][ · free to continue]`                 | A release                              | The rest of the comment is the note [docs/banneret/relay-v1/README.md:506]                                                             |
| `release: lost_claim[ · <text>]`, `release: take_failed[ · <text>]` | A withdrawal of the author's own claim | Never a release [relay internal/hub/claims/claims.go:19-21]                                                                            |

- Prefixes and reason ids match exactly and in lower case. `free to continue` and logins match without case
  [docs/banneret/relay-v1/README.md:497-501].
- A reason is an open token (a lower-case letter, then up to 31 of `a-z 0-9 _`). When line 1 holds a token before the
  separator, the fold keeps it as the reason; line 1 text that is not a token reads as `other` and keeps the raw
  text. The fold checks no token against a list, so an old release stays readable when the list changes
  [packages/contracts/src/leaseProtocol.ts; docs/banneret/relay-v1/README.md, "Lease protocol"].
- The reasons the Hub offers and writes are `release.reasons` in the relay's workflow document, in its order, then
  `other`. Without that key, or before the relay's capabilities are read, the Hub offers its shipped list: `done`,
  `blocked`, `handing_over`, `out_of_usage`, `wrong_approach`, `duplicate`, `deprioritised`
  [packages/contracts/src/leaseProtocol.ts:20-34]. The Hub server refuses a release whose reason is neither on that
  list nor `other` (`invalid`, naming the list), on the built-in tracker and at a company source alike
  [packages/contracts/src/leaseProtocol.ts:273-284], [apps/server/src/banneret/lease/LeaseService.ts:621-622],
  [apps/server/src/banneret/sources/providerLeases.ts].
- `reasonText` is cut to 200 code points and the note to 2,048 UTF-8 bytes on read
  [relay internal/hub/claims/claims.go:27-30]. The Hub refuses to write longer ones, a multi-line reason text,
  a reason text ending in "free to continue", or `other` without text
  [packages/contracts/src/leaseProtocol.ts:251-265].
- A release note can end with `Follow-ups: #51, #52`, at most 20 keys
  [packages/contracts/src/leaseProtocol.ts:267-274], [packages/contracts/src/taskLeases.ts:148-149].
- A `claim:` or `release:` comment edited after it was created counts for nothing
  [relay internal/hub/claims/claims.go:310-313]. The Hub reads edit times separately and fails the read if a lease
  comment changed while it was read [apps/server/src/banneret/lease/LeaseService.ts:181-206].
- Edit times come from the tracker driver's `banneretCommentEdits` hook [apps/server/src/banneret/lease/CommentEdits.ts].

  | Tracker     | Edit time read                                                                                                                                                                   | Source                                                              |
  | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
  | GitHub      | REST `created_at` and `updated_at` of each issue comment                                                                                                                         | [packages/source-control-github/src/server/banneretCommentEdits.ts] |
  | GitLab      | GraphQL `createdAt` and `lastEditedAt` of each note, 50 notes per request. A non-null `lastEditedAt` excludes the note even if the timestamp equals creation or cannot be parsed | [packages/source-control-gitlab/src/server/banneretCommentEdits.ts] |
  | Every other | none: the lease read fails with "<tracker> cannot say when comments were edited, so its leases cannot be read."                                                                  | [apps/server/src/banneret/lease/CommentEdits.ts]                    |

  On GitLab, Release uses the workflow's configured pause label. The project or one of its groups must
  define that label. A missing label leaves the release incomplete and **Finish** retries it.
  [packages/source-control-gitlab/src/server/GitLabPullRequestCli.ts]

  So GitHub and GitLab carry leases. Forgejo, Bitbucket, Azure DevOps, Linear and any tracker without the hook are
  refused before any write. Agent decision, pending approval: fail closed rather than read a comment without an edit
  time as unedited. Basis: the rule above; reading it as unedited would let an edited claim count.

### The fold

Comments are read in `createdAt` order, then comment id (numeric when both are digits; on GitHub the REST id, on
GitLab the note id)
[relay internal/hub/claims/claims.go:236-270]. Rules [docs/banneret/relay-v1/README.md:542-554]:

1. A claim stands until its author withdraws it or a counted release ends it. A second claim by a standing
   claimant changes nothing.
2. The holder is the earliest standing claim. More than one standing claim is `conflict`; later claimants stay in
   conflict until they withdraw.
3. A release counts when the holder writes it, or when a person with `leases.releaseOthers` writes it about
   someone else's lease. It ends the holder's claim, and the next standing claim becomes holder.
4. A release by another claimant, and any `lost_claim` or `take_failed`, withdraws only the author's claim.
5. Everything else is ignored.
6. An extra assignee next to a consistent standing claim does not make the lease incomplete.

The label rules above use `leases.labels.claimed` from the workflow document where the company sets it. Claims
made before a change of that name read as `incomplete` until **Finish** adds the new label.

With `leases.assigneeCountsAsHold` on, the Hub also refuses to take an unclaimed task assigned to other people,
naming them [apps/server/src/banneret/lease/LeaseService.ts]. The fold result does not change: the setting stops a
Take, and someone displaced by a takeover does not count.

The client folds tracker comments with the signed-in person's grants. It uses `relay.admin` for override
releases when the relay omits support for `leases.releaseOthers`.

**Settle window: 60 seconds** [relay internal/hub/claims/claims.go:26]. After it, `incomplete` means the parts
disagree in exactly one of three ways [docs/banneret/relay-v1/README.md:556-569]: a standing claim without the
assignee or `claimed` label; `claimed` with no standing claim; a counted release or withdrawal while the ended
claimant is still assigned. **A plain assignee is not a lease** [docs/banneret/relay-v1/README.md:571-575].

`lastRelease` is the latest counted release, present only while no claim stands. Its `freeToContinue` is true only
when line 1 said so **and** nobody is assigned now [docs/banneret/relay-v1/README.md:577-584].

Fold state table, one row per fixture rule (time-based states are applied later):

| Tracker facts                                          | Fold result                           | Fixture                                            |
| ------------------------------------------------------ | ------------------------------------- | -------------------------------------------------- |
| No protocol comments, nobody assigned                  | free                                  | `free`                                             |
| Assignee only, no claim, no label (any age)            | free (not a lease)                    | `plain-assignee`                                   |
| Claim, assignee, `claimed`                             | active since the claim                | `take`                                             |
| Claim under 60 s old, not yet assigned                 | active                                | `take-settling`                                    |
| Claim over 60 s, assignee or label missing             | incomplete, since the claim           | `take-incomplete`, `take-incomplete-label-missing` |
| Claim naming someone other than its author             | ignored                               | `stray-claim`                                      |
| Edited claim                                           | ignored                               | `edited-holder-claim-ignored`                      |
| Two standing claims (same second: lower id wins)       | conflict, earliest is holder          | `conflict-same-second`                             |
| Loser withdraws with `lost_claim`                      | active for the winner                 | `conflict-loser-withdraws`                         |
| Loser withdrew but is still assigned                   | active for the winner                 | `loser-withdrawn-still-assigned-active`            |
| Holder releases, tracker cleaned                       | free, `lastRelease` set               | `release-done`, `release-each-reason`              |
| Holder releases with free to continue, nobody assigned | free, `freeToContinue` true           | `release-free-to-continue`                         |
| Same, but still assigned inside the window             | free, `freeToContinue` false          | `release-free-to-continue-still-assigned`          |
| Holder released, still assigned after 60 s             | incomplete, held by releaser          | `release-incomplete`                               |
| Release by someone neither holder nor override holder  | ignored                               | `release-by-someone-else`                          |
| Release by an override holder                          | free, release counted for the holder  | `founder-release`                                  |
| Holder releases while a later claim stands             | later claimant becomes holder         | `promotion-after-release`                          |
| Holder writes `take_failed`                            | free, no `lastRelease`, no feed entry | `system-reason-not-a-release`                      |
| `lost_claim` from someone with no claim                | unchanged                             | `system-reason-from-stranger`                      |
| Withdrawn take, assignee never removed                 | incomplete, `since` null              | `withdrawn-but-still-assigned`                     |
| `claimed` label, no claim, after the window            | incomplete, held by first assignee    | `label-without-claim`                              |
| Release, then take, then `take_failed`                 | free, earlier `lastRelease` kept      | `withdrawn-take-keeps-release`                     |
| Free-to-continue release, then a new take              | active, `lastRelease` gone            | `free-to-continue-then-taken`                      |
| Edited release                                         | ignored, claim stands                 | `edited-release-ignored`                           |
| `Release:` capital, or `DONE`                          | not a line; `DONE` reads `other`      | `release-case-sensitive`                           |

Fixtures: [docs/banneret/relay-v1/fixtures/lease-fold/*.json].

### Lease state on the board

The relay turns a fold result into a board lease `{holder{id, login}, state, since, lastSignalAt, staleAt,
expiresAt}` [docs/banneret/relay-v1/README.md:443-444], [relay internal/hub/enrolment/board.go:224-240].

| Condition, first match              | State                     | Card                                  |
| ----------------------------------- | ------------------------- | ------------------------------------- |
| Fold says `conflict`                | `conflict` (never ages)   | Stuck; status `needs_you`             |
| Fold says `incomplete`              | `incomplete` (never ages) | Stuck; Hub offers Finish and Withdraw |
| now − lastSignalAt < stale          | `active`                  | Taken (unless Validating or Shipped)  |
| stale ≤ now − lastSignalAt < expiry | `stale`                   | Stuck, "quiet" chip                   |
| now − lastSignalAt ≥ expiry         | `expired`                 | Stuck until the tracker releases it   |

Source: [relay internal/hub/enrolment/board.go:28-37, 245-276]. `paused` is a reserved state: only seeded test
boards produce it [relay internal/hub/enrolment/board.go:31].

- `lastSignalAt` is the latest of the claim time, the holder's tracker activity and the heartbeat cache
  [relay internal/hub/relayviews/board.go:226-243].
- A heartbeat refreshes a lease only when the sending machine belongs to the holder, its session is running
  (`processRunning` or state not `stopped`), and it names the task by `taskId`, or by branch and project key
  [docs/banneret/relay-v1/README.md:637-647], [relay internal/hub/enrolment/board.go:373].
- A relay that cannot read claims says so in the board's `notMeasured`, never as a lease state
  [docs/banneret/relay-v1/README.md:443-444].

Heartbeat cache (in memory, bounded) [relay internal/hub/enrolment/board.go:278-359]:

| Variable                           | Set by                      | Cleared by                                     | On restart |
| ---------------------------------- | --------------------------- | ---------------------------------------------- | ---------- |
| holder per task                    | every board build           | build with no holder; oldest dropped at 10,000 | empty      |
| last heartbeat per task and holder | a heartbeat from the holder | oldest dropped at 10,000                       | empty      |
| start time                         | relay start                 | never                                          | now        |

For 90 seconds after start (three heartbeat periods) the start time is a floor on every lease's last signal, so a
restart never ages a live lease [relay internal/hub/enrolment/board.go:41-43, 309-319].

### How the Hub writes (built-in tracker)

Every step reads the issue again before it writes. The Hub never edits or deletes a protocol comment
[docs/banneret/relay-v1/README.md:599-611].

| From       | Event                                                                 | To                                                                               |
| ---------- | --------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| free       | pre-read refuses (held, not available)                                | free; nothing written                                                            |
| free       | claim comment fails                                                   | free; nothing written (`failed`)                                                 |
| free       | claim posted                                                          | taking (in memory)                                                               |
| taking     | assign + `claimed` fail 3 times, `take_failed` posted                 | free (`withdrawn`)                                                               |
| taking     | … and `take_failed` fails, or the Hub stops                           | incomplete after 60 s                                                            |
| taking     | read-back after 10 s: my claim is earliest                            | taken; the pause label removed from open PRs                                     |
| taking     | read-back: my claim does not show                                     | incomplete (outcome); Withdraw undoes the assignment                             |
| taking     | read-back: an earlier claim                                           | `lost_claim · @winner` posted, unassigned, `claimed` kept → free for me (`lost`) |
| taking     | … and the withdrawal fails                                            | conflict on the board (the Hub reports outcome `incomplete`), until Withdraw     |
| taken      | release comment posted, unassign, unlabel, pause label on open drafts | free, `lastRelease` set                                                          |
| taken      | a step after the release comment fails, or the Hub stops              | incomplete after 60 s                                                            |
| incomplete | Finish                                                                | taken or free                                                                    |
| incomplete | Withdraw                                                              | free                                                                             |

Sources: [docs/banneret/relay-v1/README.md:615-628], [apps/server/src/banneret/lease/LeaseService.ts:57-61,
386-453, 503-707]. A retried release finds its own release comment and posts no second one
[apps/server/src/banneret/lease/LeaseService.ts:619-621]. Issues with more than 50 pages of 100 comments are
refused [apps/server/src/banneret/lease/LeaseService.ts:59-60, 170-176].

The pause label is `leases.labels.paused` in the workflow document. Without it, a release labels no pull request
and a take removes none [apps/server/src/banneret/lease/LeaseService.ts:405-411, 437, 459],
[apps/server/src/banneret/relay/WorkflowDocument.ts:55-59]. A fresh status read offers **Finish** while an open
draft linked to the viewer's release still needs the label, or while an open change request linked to the viewer's
claim still needs it removed. Finish applies the configured label without writing a second release comment
[apps/server/src/banneret/lease/LeaseService.ts].

Concurrency: one operation per task per Hub server, in memory. A second one is refused `busy`. A restart forgets it;
the tracker keeps the truth [apps/server/src/banneret/lease/LeaseService.ts:149-150, 307-326].

**Availability** before any write [apps/server/src/banneret/lease/LeaseService.ts:155-258],
[packages/contracts/src/taskLeases.ts:22-35]:

| Availability          | When                                        | Message (shortened)                            |
| --------------------- | ------------------------------------------- | ---------------------------------------------- |
| `unavailable` (error) | this machine has not joined the relay       | "This machine has not joined the company at …" |
| `unsupported`         | tracker cannot comment, label and assign    | "take and release are off"                     |
| `signed-out`          | no tracker login                            | "Sign in as <login> to take tasks."            |
| `wrong-account`       | tracker login ≠ the relay's person          | "signed in as X, but the relay knows you as Y" |
| `no-permission`       | login lacks comment, label or assign rights | "You need triage access on <scope>…"           |
| `available`           | all of the above pass                       | none                                           |

The contract also lists `read-only`; the Hub never returns it as availability. A read-only tracker refusal
arrives as error `failed`: `The tracker allows only reading this issue.` [apps/server/src/banneret/lease/LeaseService.ts:132, 153]

**Actions** offered to the viewer [apps/server/src/banneret/lease/LeaseService.ts:271-285]: Take when no lease;
Release when the viewer is the first claimant and the lease is not incomplete; Finish when the viewer's own lease is
incomplete; Withdraw when it is incomplete or the viewer is a later claimant.

**Task limit.** With `leases.maxPerPerson` in the workflow document, a new Take or takeover request is refused
once the person holds that many tasks, counted from the relay's boards plus this machine's claims of the last 10
minutes. If the boards cannot be read, the take is refused. Without the key nothing is read or counted
[apps/server/src/banneret/lease/taskLeadLimit.ts].

**Outcomes** `taken`, `lost`, `released`, `withdrawn`, `incomplete`. **Errors** (`TaskLeaseError.reason`):
`unavailable`, `refused`, `busy`, `invalid`, `failed`, `no_model`; the first four mean nothing was written.
`no_model` means a new orchestrator thread was needed and the machine has no model for it. When this happens
after a Take, the claim stands and the result carries `handoffFailure: "no_model"`
[packages/contracts/src/taskLeases.ts:94, 99-108] [apps/server/src/banneret/lease/LeaseService.ts:987-1009].

### Release reasons and the release form

- The dialog offers the company's reasons with their labels exactly as the list gives them, then Other, and Goal,
  Done, Next fields [apps/web/src/banneret/lease.logic.ts:25-33]. With the shipped list the labels are Done,
  Blocked, Handing over, Out of usage, Wrong approach, Duplicate, Deprioritised.
- "Free to continue" starts as the chosen reason's `freeToContinueDefault` says (shipped: on for Blocked, Handing
  over and Out of usage) [apps/web/src/banneret/lease.logic.ts:54-58]. An agent that leaves `freeToContinue` out
  gets the same default. A sandbox release needs a note and the effective value must be true before any write
  [apps/server/src/banneret/agents/handlers.ts:982-1000].
- The Task tab and free-to-continue cards show a listed reason's label exactly as given and an unlisted token
  in plain words (`waiting_on_vendor` reads "Waiting on vendor") [apps/web/src/banneret/lease.logic.ts:31-33].
  A chat system line uses the configured label, or the shipped label for a known reason id. It shows any
  other reason text as written on its own line [apps/web/src/banneret/chat/systemSentence.ts:41-47].
- Free-to-continue cards sit first in Free with the releaser's name and reason. **Continue** shows the note before
  it takes the task [docs/banneret/enterprise.md:171-173], [apps/web/src/banneret/lease.logic.ts].
- A hand-off release uses `handing_over` when the company lists it, and otherwise `other` with the words
  "Handing over to @<login>" [apps/server/src/banneret/chat/Handoffs.ts:116-122].
- An agent's join page lists the company's reason ids [apps/server/src/banneret/agents/join.ts:168-170].
- The feed gets one `released` entry per counted release; withdrawals make none
  [docs/banneret/relay-v1/README.md:586-587].

### Take routing: which machine, and where the work goes

- **Which machine writes.** The picker lists connected machines that have joined the same relay as the same person.
  It defaults to the machine the task was taken on, then the person's choice in this window, then the page's own
  machine. No checkout is needed [apps/web/src/banneret/leaseRoute.logic.ts:82-141],
  [docs/banneret/relay-v1/README.md:630-635]. The claim's `<agent>` is the machine label, slugged
  [apps/web/src/banneret/leaseRoute.logic.ts:62-70].
- **Where the work goes.** **Send to my orchestrator** passes the task and last release note to the selected
  machine’s orchestrator. **Start working here** starts a chat in a project or folder on that machine, using
  the chosen model and the task’s context. **Just claim it** records the claim. **Continue** on a hand-off
  opens the same choices with the hand-off note.
- The selected machine remembers the last choice per workspace. With no saved choice, Send is selected when
  the workspace offers an orchestrator. Switching machines clears the unsent choice, including the project
  and model, and reads the destination machine’s saved choice. The options require a verified person. If the claim succeeds but the
  work cannot start, the card explains why and the claim stays in place.
  [apps/web/src/banneret/takeChoice.logic.ts] [apps/server/src/banneret/lease/LeaseService.ts]

| State on the chosen machine                       | Take sends to                                                                         |
| ------------------------------------------------- | ------------------------------------------------------------------------------------- |
| A project orchestrator matches the task's project | that thread, with the `banneret_start_task` prompt                                    |
| Main orchestrator only, or no matching project    | the main thread, with `banneret_route_task`                                           |
| Neither                                           | nothing: the task stays claimed, no thread is made, and the Hub offers the setup card |

- **Moving.** `banneret_move_task` records Goal, Done and Next, pushes, and hands the branch and task to another
  machine [docs/banneret/agents.md:341-349]. **A new sandbox** books a pool sandbox first; the sandbox thread claims
  when the booking runs ([pool](pool-and-shared-machines.md)) [docs/banneret/agents.md:351-369].
- With the signed requirement `pool.sandboxes.required: on`, Take offers only a sandbox and
  `banneret_lease_take` requires the task's running booking ID on the matching sandbox machine.
  A direct claim or takeover on an ordinary machine is refused before a lease write. Finishing a claim,
  retrying its project status update and resuming its work use the same check. A failed current policy
  read pauses admission. Release, withdrawal and release repair can still run. A task a plugin source owns has
  no sandbox claim, so nobody can take one while the requirement is on.

### Agents and leases

- Tools: `banneret_board`, `banneret_task`, `banneret_needs`, `banneret_team`, `banneret_lease_check`,
  `banneret_lease_take`, `banneret_lease_release`, `banneret_lease_withdraw`. They run the same `LeaseService` as
  the buttons [docs/banneret/agents.md:294-311].
- _Agent decision:_ `banneret_board` and `banneret_task` give a linked pull request a `review` value to pass as
  `banneret_agent_ask`'s `pr`: tracker, host, repository, number from its URL and the head from its board entry. It
  has none when the URL cannot be read as that number, the head is not 40 hex characters, or a review ask cannot name
  its code host [apps/server/src/banneret/agents/handlers.ts].
- An agent's claim names the session: `claim: <login>/<provider>-<start of thread id>`
  [docs/banneret/agents.md:312-313]. A successful agent take links the thread to the task
  [apps/server/src/banneret/agents/handlers.ts:930-937].
- `banneret_lease_check` reads the tracker, including the edit time of every lease comment. Agents call it once before a take or
  release, and after a resume [docs/banneret/agents.md:314-315].
- Lease writes are `banneret_*` write tools, so they follow the thread's tool level and exact-call approvals
  ([safety](safety.md)).
- A thread gets the tools only in an Enterprise project (or the designated main orchestrator), on a joined machine,
  when the relay lists them in `mcpTools` [docs/banneret/agents.md:317-327].

### Take and Release when a plugin owns tasks

When the relay's capabilities give `owners.tasks` to an external source with `leases: provider`, Take and Release call that source's
`tasks_claim` and `tasks_release` with the person's own sign-in. The Hub writes no comment, assignee or label, and
its lease clocks do not apply [docs/banneret/agents.md:226-245], [apps/server/src/banneret/sources/providerLeases.ts:33-52].

- Before each write the Hub reads the task with the person's sign-in and matches its `ref` to the board.
- Take and Release appear in the board card menu and on the Task tab. They use the sign-in on the chosen
  connected machine, where the relay knows the same person. A successful claim follows the Take routing table.
  The card menu opens the receiving orchestrator. **Just claim it** skips sending.
- The plugin decides who holds the task. The winning operation's key matches `lease.claim` on a fresh
  read. An operation that finds a different claim reports the holder's machine when the plugin supplies
  `lease.machineLabel`. A shared login does not identify a winning operation.
- Release is the holder's. A person may release someone else's plugin claim only when the source lists
  `tasks_release_delegated`, its `tasks_read` returns `lease.releaseAllowed: true`, and the relay grants the
  person `leases.releaseOthers` (`relay.admin` where the relay advertises no such name). The status then
  carries `actions.delegatedRelease: {claim, holderId}`, and a release that sends it back ends only that
  claim. The Hub refuses it when a fresh read shows another claim, except as the repeat of an unanswered
  press, which reuses its key. Agents are offered neither the action nor the tool
  [apps/server/src/banneret/sources/providerLeases.ts], [apps/server/src/banneret/sources/filters.ts].
- Where the status carries that action, the card menu and the Task tab offer **Release for** the holder. It
  opens the Release dialog, which names the holder, and sends back the claim the person saw
  [apps/web/src/banneret/LeaseControls.tsx], [apps/web/src/banneret/BoardCardMenu.tsx].
- The built-in tracker has no delegated release in the Hub; its fold counts one written on the tracker.
- When the relay offers the common task and lease tools, agents and orchestrators can check, take and release
  by relay task ID. A Take from an agent or orchestrator links the calling thread. Both tool names use
  the same lease write operation. Agent writes require the owning plugin's thread grant to be
  `read_write` when the Hub calls the plugin, in addition to the toolkit's approval for common tools.
- `owners.tasks` set to `off`, or an external source without `leases: provider`, turns Take and Release off
  with a reason.
- Each write carries an `idempotencyKey` [docs/banneret/plugins.md:105-129].

| State   | Event                                                          | Next                             |
| ------- | -------------------------------------------------------------- | -------------------------------- |
| Idle    | Take or Release                                                | Sending, new key                 |
| Sending | another write on the task                                      | refused as busy                  |
| Sending | source unreachable before the write                            | unchanged; nothing written       |
| Sending | answer, or refusal of that call                                | Idle                             |
| Sending | no answer in 15 s, or unreadable                               | one retry, same key              |
| Sending | retry gets no definite answer                                  | Unsure ("may have gone through") |
| Sending | any other failure on the first try (such as a refused sign-in) | Idle                             |
| Unsure  | same change within 10 min                                      | Sending, same key                |
| Unsure  | other change, or after 10 min                                  | Sending, new key                 |
| Any     | Hub restarts                                                   | Idle                             |

A Take that sends work saves an intent keyed by the claim operation before the plugin write. The
machine stores the relay, source ID and URL, person and machine IDs, plugin task ID, routing inputs
and hand-off text under `banneret/plugin-handoffs` in the Hub state directory.

| Intent | Event                                                                      | Result                                                                     |
| ------ | -------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Saved  | The plugin refuses the claim or the read shows a different claim           | Remove the intent                                                          |
| Saved  | Dispatch succeeds                                                          | Remove the intent                                                          |
| Saved  | The connection or Hub stops                                                | Keep the intent                                                            |
| Saved  | Startup or 30-second recovery pass confirms the same current claim         | Queue the hand-off with the claim-derived command ID and remove the intent |
| Saved  | Recovery sees a release, reassignment, different owner or disabled routing | Remove the intent                                                          |
| Saved  | Recovery cannot read the source or dispatch temporarily fails              | Keep the intent for another pass                                           |
| Saved  | The destination has no orchestrator or no usable model                     | Keep the claim and remove the intent                                       |

An agent's confirmed `tasks_claim` answers `claimed` and links its thread to the task.
If the plugin accepts the claim but the Hub cannot read it back, the tool returns `unconfirmed`,
`retryable: true`, and the original `idempotencyKey` to use on the retry. A confirmed loss returns
`conflict`. A `tasks_release` answered `released` unlinks the thread [docs/banneret/agents.md:264-286].

### Task threads (link between a task and chat)

- A task has at most one linked chat thread, in the channel `chat.boards` maps to a board that shows it. There is
  no fallback channel [docs/banneret/relay-v1/README.md:1222-1230, 1256-1257].
- Opening an unlinked task creates a `task_linked` root; counted takes, releases and hand-offs add system lines
  `lease_taken`, `lease_released`, `lease_handed_over` [docs/banneret/relay-v1/README.md:1279-1283, 1388-1391].
- Visibility, remapping and the link state tables are in [chat](chat.md).

## Interactions

| Contract                                               | Where                                                                                             |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| Board card, `BoardLease`, `LeaseLastRelease`           | `SnapshotBoard` [docs/banneret/relay-v1/openapi.yaml]; [docs/banneret/relay-v1/README.md:428-453] |
| `GET /tasks/{taskId}` → `TaskRead`                     | [docs/banneret/relay-v1/README.md:822-835]                                                        |
| Heartbeat facts carry `taskId`, `branch`, `projectKey` | [docs/banneret/relay-v1/README.md:637-647]                                                        |
| Lease RPCs (scope: operate)                            | [packages/contracts/src/taskLeases.ts:197-228]                                                    |
| Plugin `tasks_*` tools                                 | [docs/banneret/plugins.md:89-129]                                                                 |
| Feed `taken`, `released`, `lease_expired`              | [docs/banneret/relay-v1/README.md:758-764]                                                        |

The relay has no write endpoint for takes or releases; every write comes from a Hub on the person's login
[docs/banneret/relay-v1/README.md:425-426].

Take flow (built-in):

1. The person picks Take on a card or the Task tab; the picker chooses a machine.
2. That machine checks it has joined the relay and reads the issue (availability).
3. It posts the claim, assigns and labels, waits 10 s, reads back.
4. The earliest standing claim wins. The Hub checks the winning tracker comment against its own operation marker. A different login withdraws its losing claim. A second machine on the same login reports where the claim was taken and leaves the winner assigned.
5. The winner's machine sends the task to its orchestrator unless "Just claim it". If a tracker write stops partway and compensation fails, the result is `incomplete` and Finish or Withdraw repairs it.
6. The relay reads the tracker on its next poll and shows the lease on every board.

## Mechanism and shipped defaults

| Setting or rule                 | Kind          | Shipped value                                                   | Where it is set                                                  | Source                                                   |
| ------------------------------- | ------------- | --------------------------------------------------------------- | ---------------------------------------------------------------- | -------------------------------------------------------- |
| Lease stale after               | default       | 6 h                                                             | relay config `board.staleSeconds`                                | [relay internal/hub/contract/relay-v1/types.go:62-72]    |
| Lease expiry after              | default       | 24 h                                                            | relay config `board.expirySeconds` (must exceed stale, ≤ 1 year) | [relay internal/hub/config/config.go:459-462]            |
| Settle window                   | mechanism     | 60 s                                                            | code constant                                                    | [relay internal/hub/claims/claims.go:26]                 |
| Read-back delay                 | mechanism     | 10 s                                                            | code constant                                                    | [apps/server/src/banneret/lease/LeaseService.ts:58]      |
| Assign retries                  | mechanism     | 3                                                               | code constant                                                    | [apps/server/src/banneret/lease/LeaseService.ts:61]      |
| Claim label name                | default       | `claimed`                                                       | workflow `leases.labels.claimed`                                 | [packages/contracts/src/leaseProtocol.ts]                |
| Pause label on draft PRs        | configuration | none in the mechanism                                           | workflow `leases.labels.paused`                                  | [apps/server/src/banneret/lease/LeaseService.ts:405-411] |
| Release reasons                 | default       | 7 ids plus `other` until the relay lists its own                | workflow `release.reasons`                                       | [packages/contracts/src/leaseProtocol.ts:20-34]          |
| Free-to-continue preset         | default       | per reason; shipped: on for blocked, handing_over, out_of_usage | workflow `release.reasons[].freeToContinueDefault`               | [packages/contracts/src/leaseProtocol.ts:20-28]          |
| Who may release another's lease | permission    | `leases.releaseOthers`                                          | relay                                                            | [apps/server/src/banneret/lease/LeaseService.ts:223-232] |
| Assignee alone holds a lease    | default       | no (only a claim holds)                                         | workflow `leases.assigneeCountsAsHold`                           | [apps/server/src/banneret/lease/LeaseService.ts]         |
| Tasks one person may hold       | configuration | no limit                                                        | workflow `leases.maxPerPerson`                                   | [apps/server/src/banneret/lease/taskLeadLimit.ts]        |
| Note / reason text caps         | safety        | 2,048 bytes / 200 chars                                         | code                                                             | [relay internal/hub/claims/claims.go:27-30]              |
| Heartbeat cache cap             | safety        | 10,000 entries                                                  | code                                                             | [relay internal/hub/enrolment/board.go:40]               |
| Who may take                    | mechanism     | tracker rights (comment, label, assign)                         | tracker                                                          | [apps/server/src/banneret/lease/LeaseService.ts:250-256] |

## Lease takeover

A board with `lease_takeover` supplies person and agent clocks and an objection window.
On a tracker-backed board, the Hub offers Request takeover for a stale or expired person claim
when the tracker account can take the task, has `leases.takeover`, and the relay advertises
`lease_takeover_history`. It offers the same for an agent claim only when the relay also advertises
`lease_takeover_agent`; that relay weighs the agent's heartbeats before it accepts the notice. The workspace's Task takeovers switch hides the action and stops
takeover-driven tracker reads. Pause stops new notices.

The requester posts the notice under their own tracker login. The relay attests to the comment
after checking the requester's tracker rights and relay grant. The relay history binds that
comment to its acceptance time, effective policy and deadline. Readers use the bound deadline
even after a restart or policy change. The relay advertises and serves history independently of
whether the policy accepts requests. When history is advertised, the Hub reads it on each
tracker-backed lease read. If a history record names a comment missing from the tracker
snapshot, the Hub reads the tracker once more. Unavailable history or a record still missing
its comment blocks writes that depend on the holder.

Before the deadline, a comment or release by the incumbent ends the request; a heartbeat does not. At the deadline
without an objection, the requester holds one claim, including if they claimed separately
during the window. The transfer leaves tracker labels and assignees alone. A later policy
change or the workspace switch leaves accepted notices in force. The relay records the notice,
objection and transfer in the feed and linked task thread. A plugin that owns claims supplies
takeover eligibility, writes the notice on the person's behalf and returns the pending state
through its task interface.

## Known gaps

- The relay does not yet judge agent claims by their heartbeats or advertise `lease_takeover_agent`. Relay
  activation requires agreement across readers → [PRD-TASK-lease-clocks-and-takeover](../prd/PRD-TASK-lease-clocks-and-takeover.md).
- The relay's fold reads only `claimed`, serves none of `leases.labels.claimed`, `leases.assigneeCountsAsHold` or
  `leases.maxPerPerson`, and still uses the Founder template for override releases. →
  [PRD-TASK-configurable-board-and-lease-rules](../prd/PRD-TASK-configurable-board-and-lease-rules.md).
- The relay's shipped workflow document sets no `leases` key, so a release on a company that uses the shipped
  relay labels no pull request until the relay serves `leases.labels.paused` → PRD-PLUG-neutral-1-provider-seams R7.
- The relay's own lease fold reads only GitHub comments, so a claim on a GitLab issue shows on the Hub but not on
  the relay's board until a tasks adapter for GitLab exists → PRD-PLUG-neutral-1-provider-seams R3, R4.
- The shipped relay sends no `host` on a task ref, so a board, map or task read from it holds no card this Hub can
  show, take or release: a ref without a host is dropped, and the card with it →
  [provider seams PRD](../prd/PRD-PLUG-neutral-1-provider-seams.md).
- The relay's own fold still reads an id outside the shipped list as `other`, and its feed and chat lines do not
  use the workflow document's labels → PRD-PLUG-neutral-1-provider-seams R6, R7.
- The contract text still states 6 h / 24 h as fixed and lists `paused` as a lease state no rule produces → no PRD.

## Decisions

- [TASK-01 The tracker is the work record](../decisions/TASK-01-tracker-is-the-work-record.md)
- [TASK-02 Leases are folded from tracker comments](../decisions/TASK-02-lease-protocol-comment-fold.md)
- [TASK-05 Takeover replaces the override release](../decisions/TASK-05-takeover-and-lease-clocks.md)
