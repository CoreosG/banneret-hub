# Today, Needs you and Feed

**Status:** Approved · 2026-12-01

> Reflects fork `3435387e59` and relay `6e72d84e3`. Map = shipped and approved.
> The Working now filter, Stuck controls and Health source naming reflect the web code at this page's revision.

## What it is

Today, Needs you and Feed are the company pages of an Enterprise workspace. They show what the active
workspace's relay says. Needs you also reads exact-call approvals, workflow reviews and kept worktrees for the
active workspace. Personal has only these local sources.

- **Today** answers five questions on one page: what needs you, what is stuck, which agents work now, what shipped,
  and how things are (Health).
- **Needs you** is the full list of items waiting on the person, most urgent first.
- **Feed** is the company's activity, newest first, with the **Graveyard** (tasks ruled dead, each with its cause)
  as a second tab.

The relay derives the company feed rows. The Hub combines the scoped local sources with that feed. A page that the relay does not advertise is
not shown; before the relay's capabilities are first read, every section shows with its last-known state
[apps/web/src/banneret/relayFeed.logic.ts:180-187]. The pages never record or show human activity times; they show agent sessions and machine connectivity.

## Parts

| Part                                                         | Where                                                     | Source                                                |
| ------------------------------------------------------------ | --------------------------------------------------------- | ----------------------------------------------------- |
| Today page                                                   | web `apps/web/src/banneret/TodayPage.tsx`, route `/today` | [apps/web/src/routes/_chat.today.tsx:3]               |
| Today and Needs rows (Needs, Stuck, Working, Shipped, alarm) | web `TodayRows.tsx`                                       | [apps/web/src/banneret/TodayRows.tsx:178-471]         |
| Block view and header counts (pure)                          | web `today.logic.ts`                                      | [apps/web/src/banneret/today.logic.ts:14-85]          |
| Plain words for kinds, states, reasons                       | web `relayFeed.logic.ts`                                  | [apps/web/src/banneret/relayFeed.logic.ts:5-128]      |
| Needs you page, route `/needs`                               | web `NeedsPage.tsx`                                       | [apps/web/src/routes/_chat.needs.tsx:3]               |
| Feed page with Graveyard tab, route `/feed`                  | web `FeedActivityPage.tsx`, `feed.logic.ts`               | [apps/web/src/banneret/FeedActivityPage.tsx:1-4]      |
| Health tile                                                  | web `ui/HealthTile.tsx`                                   | [apps/web/src/banneret/ui/HealthTile.tsx:12-50]       |
| Client copy of the feed per relay                            | web `relayFeedStore.ts`                                   | [apps/web/src/banneret/relayFeedStore.ts:1-4]         |
| Active-workspace feed and permission filter                  | web `useEnterpriseFeed.ts`                                | [apps/web/src/banneret/useEnterpriseFeed.ts:30-81]    |
| Relay calls, reshaping, event stream, snapshot poll          | app server `relay/RelayFeed.ts`                           | [apps/server/src/banneret/relay/RelayFeed.ts:1-8]     |
| `GET /today`, `GET /needs`, Needs assembly                   | relay `enrolment/needs.go`                                | [relay internal/hub/enrolment/needs.go:144-457]       |
| Today blocks from the work source                            | relay `relayviews/relayviews.go`                          | [relay internal/hub/relayviews/relayviews.go:273-416] |
| Health sources, alarm webhook                                | relay `enrolment/alarms.go`, `config/config.go`           | [relay internal/hub/enrolment/alarms.go:21-161]       |
| Feed and Graveyard reads                                     | relay `enrolment/feed.go`, `relayviews/feed.go`           | [relay internal/hub/enrolment/feed.go:19-160]         |

## Behaviour

### Page frame

- Each page opens with a header bar naming the company and the page ("<company> / Today")
  [apps/web/src/banneret/TodayRows.tsx:67-94].
- The content sits in a centred column of at most 1200 px and scrolls inside the page, never the window
  [apps/web/src/banneret/ui/tokens.css:131-133] [apps/web/src/banneret/TodayRows.tsx:87-91].
- Without a joined Enterprise workspace the page shows one quiet line: "No company here yet."
  [apps/web/src/banneret/TodayPage.tsx:264-274]. Needs you shows that line only in an Enterprise
  workspace; in Default and Solo ones it shows its empty state, "Nobody needs you right now."
  [apps/web/src/banneret/NeedsPage.tsx].
- When the relay does not advertise the section, the page says "<company> does not offer Today."
  [apps/web/src/banneret/TodayPage.tsx:277-284].
- When the relay cannot be reached, the page keeps the last good copy and shows its age
  [apps/web/src/banneret/relayFeedStore.ts:1-4] [docs/banneret/enterprise.md:99-101].

### Today layout

| Region                      | Blocks                                                                 | Source                                        |
| --------------------------- | ---------------------------------------------------------------------- | --------------------------------------------- |
| Header                      | Title, nonzero Needs you, Stuck and Shipped counts, Refresh and Search | [apps/web/src/banneret/TodayPage.tsx]         |
| Dashboards row              | Links from the relay's `dashboards` list, opened in the system browser | [apps/web/src/banneret/TodayPage.tsx:443-461] |
| Left column (3 parts wide)  | Needs you, then Stuck                                                  | [apps/web/src/banneret/TodayPage.tsx:323-354] |
| Right column (2 parts wide) | Working now, then Shipped                                              | [apps/web/src/banneret/TodayPage.tsx:355-395] |
| Below, full width           | Health tiles (alarms first, then available measures)                   | [apps/web/src/banneret/TodayPage.tsx]         |

The two columns stack into one under 1100 px (68.75 rem) [apps/web/src/banneret/ui/tokens.css:137-155]. Health
tiles fill a grid of tiles at least 168 px wide [apps/web/src/banneret/ui/tokens.css:157-162].

### Block states

Each of the five blocks is drawn in exactly one of three looks [apps/web/src/banneret/today.logic.ts:12-20].

| Look           | When                                                | What is drawn                                                   | Source                                        |
| -------------- | --------------------------------------------------- | --------------------------------------------------------------- | --------------------------------------------- |
| `rows`         | The block has items                                 | A section with a count                                          | [apps/web/src/banneret/TodayPage.tsx]         |
| `not_measured` | No items, and at least one source could not be read | The block collapses and contributes to the shared source notice | [apps/web/src/banneret/TodayPage.tsx]         |
| `empty`        | No items, every source read                         | One quiet line with a fact and a hint, e.g. "Nothing is stuck." | [apps/web/src/banneret/TodayPage.tsx:116-118] |

A block with an unread source keeps any available rows. Today groups failed or unread sources by source id in one status line. The status line prefers a source with plain-language detail and falls back to the first source's reason. Board uses the same status line. Retry rereads Today and Needs you and waits for a snapshot read for the active relay, without moving the visit cutoff. An HTTP 429 disables Retry for the relay's `Retry-After` delay, with a minimum of three seconds [apps/web/src/banneret/TodayPage.tsx] [apps/web/src/banneret/FeedParts.tsx].

Not-measured reasons in plain words [apps/web/src/banneret/relayFeed.logic.ts:117-128]:

| Reason               | Shown as                           |
| -------------------- | ---------------------------------- |
| `never_read`         | not read yet                       |
| `unreachable`        | the source could not be reached    |
| `auth_failed`        | sign-in to the source failed       |
| `permission_missing` | a permission is missing            |
| `rate_limited`       | the source is rate limited         |
| `stale_publication`  | the source is out of date          |
| `malformed`          | the source's answer was unreadable |
| `not_configured`     | not set up on this relay           |
| `too_large`          | the source's answer was too large  |
| anything else        | not measured                       |

### Where each block comes from

| Block       | Relay source                                                                                     | Rule                                                                                                                                                                                                                                                 | Source                                                                                                |
| ----------- | ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Needs you   | The person's Needs you items (see below), first 20 items, `nextCursor` continues in `GET /needs` | Ordered by class, then oldest first                                                                                                                                                                                                                  | [relay internal/hub/enrolment/needs.go:447-457] [docs/banneret/relay-v1/README.md:272-275]            |
| Shipped     | Merged pull requests from the work source                                                        | Only merges strictly after `since` when the Hub sends one                                                                                                                                                                                            | [relay internal/hub/relayviews/relayviews.go:285-295]                                                 |
| Working now | Active runs on the Hub and its linked hosts, supplemented by relay agent sessions                | One row per active thread. Relay records for the same thread merge into its row. Relay sessions outside the known hosts also appear.                                                                                                                 | [apps/web/src/banneret/useAgentActivity.ts] [apps/web/src/banneret/agentActivity.logic.ts]            |
| Stuck       | Stuck rows from the work source, merged per task and pull-request author                         | Rules in fixed priority; items without a task are one per subject and rule. When the relay sends a cutoff, items older than it fold into one "N older items" line; with more than one board a board filter narrows the block (see Stuck block below) | [relay internal/hub/relayviews/relayviews.go:257, 329-374] [docs/banneret/relay-v1/README.md:221-251] |
| Health      | Configured health sources and active alarms                                                      | Shown only to holders of `hub.health` and only when sources are configured                                                                                                                                                                           | [relay internal/hub/enrolment/needs.go:427-431] [relay internal/hub/enrolment/alarms.go:127-161]      |

The relay holds at most 20 items per block (`TodayBlockMax`) [relay internal/hub/enrolment/needs.go:22-23, 439-441].
The Hub keeps at most 20 relay items per block and 32 not-measured lines
[apps/server/src/banneret/relay/RelayFeed.ts:351-357].

**Working now row.** A Hub thread appears while it has a run preparing, starting, running or waiting. A thread
whose agent marked a background wait that only the person can end (such as a sign-in link) appears as waiting,
even after its run ended. A thread
the sidebar shows as working because its delegated task runs on another connected environment appears too. Other
queued and ended runs add no row. The Hub reads each connected environment's threads as the sidebar does, also
while the thread list resynchronizes, and includes threads hidden by sidebar tag filters. Of those, only the
active workspace's threads and its main orchestrator appear, plus tasks they delegated to another connected
environment, whichever workspace that environment files them under. A thread waiting on such a task shows as
waiting when the task waits. A confirmed client gets activity from the Hub's outgoing links through
`banneretRelay.linkedAgentActivity`. The server shares a poll across subscribers and refreshes it every 10 seconds
while at least one subscribes. Each peer read times out after 4 seconds. The peer authenticates the link and
shows the work it started that it can see through thread discovery. Confirmed Full access links use the
source host's signing key to read other
active threads the receiving host allows them to discover. A connected environment is the only source for its
own threads, even when the same host is also linked. Peer reports carry no workspace, so runs reported for a host
this client is not connected to appear in every workspace. The thread ID deduplicates observations across hosts and the relay.
A host's live activity supersedes its relay `working` and `waiting` records. When that host disconnects,
its rows disappear until the Hub observes new activity there
[packages/contracts/src/banneretRelayFeed.ts] [apps/web/src/banneret/useAgentActivity.ts]
[apps/server/src/banneret/linkedAgentActivity.ts].

The relay contributes sessions marked working or waiting and does not add a row for a held claim alone. A relay
row's `since` is when the relay first saw that state. A working Hub row counts from the run's start. A waiting Hub
row counts from when its blocking question or approval was raised. A thread waiting or working through a task on
another connected environment counts from when the first such task entered that state. A row with none of these times
shows no duration
[relay internal/hub/relayviews/relayviews.go:297-328] [packages/contracts/src/banneretRelayFeed.ts]
[apps/web/src/banneret/agentActivity.logic.ts].

Agent decision: after a wait is answered, a working row counts from the run's start again. Basis: the thread records
no time for the resume.

- Title: the task's title, the thread's title from its host, or "Agent session on <machine label>" when neither
  title is available. If there is no machine label, the fallback reads "another machine"
  [apps/web/src/banneret/today.logic.ts:109-123]
  [apps/web/src/banneret/TodayRows.tsx:333-400].
- Meta: "agent working" or "agent waiting", elapsed time when `since` is available, and the session count. Relay-only
  rows also show the relay's login [apps/web/src/banneret/TodayRows.tsx]. These timestamps are agent facts.
- A green dot means working and amber means waiting [apps/web/src/banneret/today.logic.ts:77-85].
- The relay maps session states: working and live-at-usage-limit to `working`; waiting-for-you to `waiting`; idle and
  uncertain to `idle`; not heard from to `not_heard_from`; every other state to `stopped`
  [relay internal/hub/relayviews/relayviews.go:259-271].

**Stuck row.** Subject: task title; else number and repository from its link; else "repo · job", "repo · run" or the repository alone;
else "No task or pull request named". Each rule shows as a chip in the relay's order, then "stuck <duration>" and
"claimed by <login>" [apps/web/src/banneret/TodayRows.tsx:297-330] [apps/web/src/banneret/relayFeed.logic.ts:88-115].
The relay's fixed rule priority is `dev_red`, `check_failed`, `deploy_failed`, `watched_job_down`, `unreviewed`,
`claim_quiet`, `checks_queued` [relay internal/hub/relayviews/relayviews.go:257].

**Stuck block.** When the relay sends a cutoff (`foldAfterSeconds`), items stuck for longer fold into one line "N older
items" ("1 older item") under the recent ones. The line opens the older items in place and then reads "Hide older
items". The button exposes its open or closed state through `aria-expanded`. Without a cutoff nothing folds. An item
whose time cannot be read stays in view
[apps/web/src/banneret/today.logic.ts:136-145] [apps/web/src/banneret/TodayPage.tsx:162-242].
When the company has more than one board, the section header offers a board filter, "All boards" or one board.
With one board or none, the filter is hidden. An item belongs to a board when its task is a card on that board. An
item with no task belongs to no board, so it shows only under "All boards". The count in the header and the older
line follow the filter. A board with nothing stuck keeps the filter and says "Nothing is stuck on this board." If the
relay sends no Stuck items at all, the filter sits beside the quiet message. A choice of a board that no longer exists
falls back to "All boards"
[apps/web/src/banneret/today.logic.ts:147-169] [apps/web/src/banneret/TodayPage.tsx:103-136, 162-202].

Stuck keeps two states, in the page's memory only:

| State        | Values                   | Starts     | Changes when                     | Falls back or resets                                                                                              |
| ------------ | ------------------------ | ---------- | -------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Board filter | All boards, or one board | All boards | the person picks an option       | to All boards when the chosen board leaves the relay's board list or the company is down to one board or none     |
| Older items  | closed, open             | closed     | the person clicks the older line | stays as it is when the filter or the data changes; a refresh keeps both; leaving Today and returning resets both |

Nothing is saved. The older line counts only what the filter lets through.

**Shipped row.** The summary, then "repo · #PR", how live it is ("merged, live", "merged, not live yet", "merged,
deploy failed", "merged") and when [apps/web/src/banneret/TodayRows.tsx:401-434]
[apps/web/src/banneret/relayFeed.logic.ts:27-33].

**Health tile.** The source's name, a state word with a coloured dot, the summary and the observation time when supplied. Unmeasured sources appear in the shared source notice, including those also reported in the health source list. The label is the relay's plain name for the source, or its id spoken aloud [apps/web/src/banneret/ui/HealthTile.tsx] [apps/web/src/banneret/TodayPage.tsx].

### The visit boundary ("since your last visit")

The boundary lives only on this device, one record per relay, under the browser key `banneret.today.visit.<relay>`
[apps/web/src/banneret/relayFeedStore.ts:246-265]. The relay never stores the Hub's boundary
[docs/banneret/relay-v1/README.md:192-196].

| Device event                                  | Saved record `{opened, since}`              | `since` sent  | Source                                            |
| --------------------------------------------- | ------------------------------------------- | ------------- | ------------------------------------------------- |
| First open, or storage cleared                | `opened` = now, `since` = none              | none          | [apps/web/src/banneret/relayFeedStore.ts:254-260] |
| Open at least 30 minutes after the last open  | `since` = previous `opened`; `opened` = now | previous open | [apps/web/src/banneret/relayFeedStore.ts:257]     |
| Open within 30 minutes                        | `since` kept; `opened` = now                | same boundary | [apps/web/src/banneret/relayFeedStore.ts:256-260] |
| Refresh button, event-driven refetch, restart | record read, not changed                    | same boundary | [apps/web/src/banneret/TodayPage.tsx:242-243]     |
| Storage unreadable                            | nothing saved                               | none          | [apps/web/src/banneret/relayFeedStore.ts:262-264] |

Only opening Today (the page mount for that workspace's relay) counts as an open
[apps/web/src/banneret/TodayPage.tsx:257-262]. A read whose boundary changed while it was in flight is dropped
[apps/web/src/banneret/relayFeedStore.ts:270].

### Needs you

On desktop and web, the sidebar’s **Needs you** entry opens the standalone list in the current workspace.
When the workspace has no usable main orchestrator, the page offers **Set up orchestrator** as a separate action.
The Orchestrator surface has its own **Work** tab with Needs you rows that open their source, such as a message,
an approval or a thread question.
[Orchestrator surface](orchestrators.md#orchestrator-surface)

Needs you is the one place that lists what waits on the person's decision. A background wait that only the
person can end counts as a thread question: the relay is told the agent waits on a question, and the item stays
until the wait ends [apps/server/src/banneret/NeedsWorkspace.ts] [apps/server/src/banneret/relay/Facts.ts].
It has no question card in the thread, so its row on the Work tab reads **Waiting** and "Opens the thread", and
this machine titles the relay's item "An agent is waiting for you"
[apps/web/src/banneret/orchestratorSurface/needsYou.ts].

**Workflow questions.** In a company workspace, each open question of a workflow run is listed under **Workflow
questions** (All and Questions), on the Work tab, and in the Needs you count. **Open in Workflows** opens the
run's row there, which is where it is answered. A question is listed only when the threads it names (its run's
latest agent thread, and a thread the run is about) are all the workspace's. A question that names no thread
shows only in Workflows. Personal and Solo workspaces list none
[apps/web/src/banneret/WorkflowQuestionNeeds.tsx] [apps/web/src/banneret/workflowQuestionNeeds.logic.ts].

**Workspace.** The server scopes local Needs you reads to the active workspace before returning item titles.
A thread belongs to the project it runs in on the machine that holds it. No project uses the thread's recorded
workspace. Delegation does not affect either rule. A completed or settled delegate can still have a real
pending question or approval. Completion alone creates no Needs you item. A delegated thread cannot file
orchestrator open items on behalf of its parent.

The sidebar badge uses the visible company feed and the same pending exact-call approvals from all connected
machines that the Needs you list shows. The Hub verifies relay thread links against server workspace ownership
and drops cleared questions and approvals. An unverified remote thread resolves as unavailable without a title
and its relay row is withheld. Entering Needs you keeps the current workspace.

**Classes.** The relay orders items by class, then oldest first, then the order it recorded them, then id
[relay internal/hub/enrolment/needs.go:25-48]. The class of a kind is fixed in the contract
[relay internal/hub/contract/relay-v1/types.go:474-486]:

| Class                               | Kinds                                                                                                                                                                                                        |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1, an agent is blocked on you       | `chat_ask`, `thread_question`, `thread_approval`                                                                                                                                                             |
| 2, waits on your review or decision | `agent_ask`, `review_request`, `handoff_offer`, `handoff_stalled`, `chat_join_requests`, `pull_request`, `pr_approval`, `approval_request`, `waiting_for_approver`, `promotion`, `review_question`, `health` |
| 3, you were mentioned or written to | `agent_inbox`, `mention`, `agent_message`, `agent_question`                                                                                                                                                  |
| 4, a recommendation                 | `recommendation`                                                                                                                                                                                             |
| 5, anything else                    | `other` and unknown kinds                                                                                                                                                                                    |

**Sources the relay merges, per person** [relay internal/hub/enrolment/needs.go:144-264]:

1. The person's chat inbox: asks, mentions, DMs, review and hand-off items (CHAT owns these).
2. Seat requests on a shared machine, for people with `hub.pool` (see Known gaps for the role check). Only a
   machine that offers workspaces takes requests.
3. Pull request approvals from the board source, only for tasks the person may see.
4. Agent threads waiting on the person (a question or a permission), only from machines heard within 90 seconds
   [relay internal/hub/enrolment/needs.go:203-219] [relay internal/hub/store/relay_team.go:18].
5. Items from an optional extra needs source.
6. One `health` item per active critical alarm, for each critical recipient with `hub.health`
   [relay internal/hub/enrolment/needs.go:230-245].
7. One `approval_request` item per waiting or stale request for each person with current task and repository
   scope and the named deciding permission, when the relay advertises `approval_requests`. See
   [Approval requests](safety.md#approval-requests).

**Titles are neutral.** A title never holds text a person or agent wrote.

| Kind               | Title                                     | Source                                                                   |
| ------------------ | ----------------------------------------- | ------------------------------------------------------------------------ |
| `thread_question`  | An agent is asking you a question         | [relay internal/hub/enrolment/needs.go:94-97]                            |
| `thread_approval`  | An agent needs your approval              | [relay internal/hub/enrolment/needs.go:94-97]                            |
| `mention`          | New message in #<channel>                 | [docs/banneret/relay-v1/README.md:313-321]                               |
| `agent_message`    | New direct message from <login or handle> | same                                                                     |
| `chat_ask`         | Question from <agent handle>              | same                                                                     |
| `review_request`   | Review requested by <agent handle>        | same                                                                     |
| `handoff_offer`    | Hand-off offered by <login>               | same                                                                     |
| `handoff_stalled`  | Hand-off waiting on <login>               | same                                                                     |
| `approval_request` | An approval request needs your attention  | [relay-v1 contract](../../banneret/relay-v1/README.md#approval-requests) |

When there is no orchestrator to send a hand-off to, the Hub says so
([Take and hand-off routing](orchestrators.md#take-and-hand-off-routing)). It adds "No orchestrator is set up, so it
waits for you to accept it." to the title of a `handoff_offer` that the person's own rule covers. For one they already
accepted it makes its own item, `handoff_waiting` ("Hand-off from <login>." and the reason), from the next check on. It
lists it first, opens the hand-off, and drops the relay's `handoff_stalled` for the same one.

The question or hand-off goal is carried in its own field (`ask.question`, `goal`, at most 300 characters) and shown
under the title to the person only [apps/web/src/banneret/TodayRows.tsx:203-225]
[apps/server/src/banneret/relay/RelayFeed.ts:314]. The reason: `GET /needs` is read as the person, so a title
could reach an agent that may not read the message [docs/banneret/relay-v1/README.md:323-327].

**Who sees what.**

- Only a person reads Needs and Today. A call made for an agent (`asHandle`) gets 403 "Only a person reads what
  needs them." [relay internal/hub/enrolment/needs.go:325-331].
- Items about a task the person may not see, and items from a person they may not see, are dropped
  [relay internal/hub/enrolment/needs.go:247-261].
- `health` items need `hub.health`, on the relay and again in the Hub
  [relay internal/hub/enrolment/needs.go:248-249] [apps/web/src/banneret/useEnterpriseFeed.ts:78].
- The Team, Health and Pool sections need `hub.team`, `hub.health` and `hub.pool` in the Hub
  [apps/web/src/banneret/useEnterpriseFeed.ts:60-62].
- An item from chat (`chat_ask`) is shown only when the relay's chat flags include `asks`
  [apps/web/src/banneret/TodayRows.tsx:201].

**Row.** Kind icon, title, kind label and "from <login>", relative time, the detail, an inline answer form for an
open ask, and "Recommended: …" when present [apps/web/src/banneret/TodayRows.tsx:178-294]. A chat item offers "Open
conversation" and "Mark read"; any other item opens its thread when this app knows that machine and thread, else
its http(s) link, else says "on <machine>" [apps/web/src/banneret/relayFeed.logic.ts:152-178]. Kind labels
[apps/web/src/banneret/relayFeed.logic.ts:5-25]; an unknown kind is "Item".

**Needs page.** Header summary "N items listed, most urgent first". Local exact-call approvals and workflow review
items come first, under All and Reviews, then, under All, the kept worktrees of connected machines (see
[machines-and-environments.md](machines-and-environments.md), Kept worktrees; they are not in the sidebar count).
The filters are All, Questions, Mentions and Reviews. Relays and workspaces that enable
[approval requests](safety.md#approval-requests) also show Approvals. "Load more" reads the next page
[apps/web/src/banneret/NeedsPage.tsx]. Asks, hand-offs and join requests render as their own cards when the
relay's chat flags offer them.

**Source locator.** Every item carries a typed `locator` that names its source, so a client opens the source and
never a Needs you page ([PRD-ORCH-thread-header](../prd/PRD-ORCH-thread-header.md), part C). The server derives it from
the fields the item holds [apps/server/src/banneret/NeedsLocatorOf.ts]:

| Item                                                               | Locator                                                            |
| ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| Mention, message, direct message (has `chatRead`)                  | `message`: conversation, thread root, `seq` (scroll and highlight) |
| `thread_question`                                                  | `threadQuestion`: environment, thread, question id                 |
| `thread_approval`                                                  | `approval` (scope `thread`)                                        |
| Held exact call on this machine                                    | `approval` (scope `call`), also on the approval card               |
| `review_request`, `chat_ask`                                       | `ask`                                                              |
| `pull_request`, `pr_approval`, `waiting_for_approver`, `promotion` | `pullRequest` (its link)                                           |
| `review_question`                                                  | `personaRequest`                                                   |
| Workflow review                                                    | `workflowReview`: environment, thread                              |
| `approval_request`                                                 | `approvalRequest`: fingerprint                                     |
| Hand-off, join requests, agent inbox                               | `handoff`, `joinRequests`, `agentInbox`                            |
| Open item                                                          | `openItem`: workspace, item id                                     |
| Any other item in a thread, then any with a link                   | `thread`, then `link`                                              |
| Nothing to open                                                    | `inline`: the row is its own place                                 |

`server.banneretNeedsResolve` takes a workspace and a locator, for a person's session only, and answers `available`
(with whether the source is `local` to this machine, a title, and for a message its id so the client can scroll to it and
highlight it) or `unavailable`. The client then says the source is gone and offers **Dismiss**.

- **Authority is the target's.** The server reads the target's own workspace and checks it against the one asked about.
  A source that is missing, belongs to another workspace, or is not one this person may open here gets the same
  `not_available` answer with no title, so the call cannot be used to find out what exists elsewhere. A state is said
  only after that check: `question_answered`, `approval_decided` and `approval_gone` for a thread or held call the
  person may open, and `no_source` for a link that is not a web link.
- **Which question.** A thread question or approval is the one the item names only if the thread's waiting request has
  that id, or was raised no later than the item (with a minute for clock skew). A newer request means the old one was
  answered. The relay's item id is its own, so the locator carries the item's time.
- **Another machine.** A thread there is `available` (not `local`) only when this person linked that machine and
  Linked environments is on.
- **Messages.** The conversation is read for the message at the locator's `seq` (under its thread root for a reply). A
  deleted message, a deleted root and a message not found within the pages read are `not_available`.
- **Company relay sources** (asks, hand-offs, approval requests, join requests, agent inbox) are `available` in a
  company workspace and `not_available` elsewhere; the relay answers when the client opens them.

**Needs you count.** The sidebar, Today and the Needs you header share the same count. Use the relay's count from the last `needs.changed` event when available. Otherwise, count the loaded visible rows from Needs you or, before that list arrives, the rows from Today. Add "+" when another page is available. Add pending held calls and open workflow questions from the active workspace, including when the relay has no rows. Counts above 99 read "99+". Zero has no badge or header count. Today links to Needs you when calls are waiting for approval [apps/web/src/banneret/today.logic.ts] [apps/web/src/banneret/useEnterpriseFeed.ts] [apps/web/src/banneret/TodayPage.tsx].

### Feed and Graveyard

- The relay derives every entry from tracker and relay events; a client cannot write one
  [docs/banneret/relay-v1/README.md:745-767].
- Task-backed entries retain their original task reference and board, project and repository scope when a card
  disappears. The snapshot and paging calls apply the stored scope and current grants before selecting entries.
  Task-backed entries with unknown scope are omitted
  [docs/banneret/relay-v1/README.md, "Feed and graveyard"].
- The snapshot files hold the latest 100 entries; `GET /feed` and `GET /graveyard` page older ones
  [docs/banneret/relay-v1/README.md:751-755] [relay internal/hub/enrolment/feed.go:19-20].
- Entry types in plain words: Taken, Released, Lease expired, PR opened, PR merged, Built, Checked, Sent back,
  Ruled dead, Comment; unknown types read "Activity" [apps/web/src/banneret/feed.logic.ts:6-20].
- `importance` only styles an entry; entries are never reordered by it [apps/web/src/banneret/feed.logic.ts:22-27].
- Snapshot and older pages merge newest first; the first copy of a repeated entry wins
  [apps/web/src/banneret/feed.logic.ts:51-62].
- A text filter (URL `q`) narrows the loaded entries of either tab [apps/web/src/banneret/FeedActivityPage.tsx:1-4].
- Feed retains its entries across a read failure. An empty Feed with a known unread shipping or working source shows one source notice with Retry. Retry requests a new snapshot read and rereads Today to update the source status [apps/web/src/banneret/FeedActivityPage.tsx].

### Client feed copy

One copy per (machine, relay) pair [apps/web/src/banneret/relayFeedStore.ts:225-238].

| State                          | Enter                            | Leave                                                | Source                                            |
| ------------------------------ | -------------------------------- | ---------------------------------------------------- | ------------------------------------------------- |
| Not watched                    | start                            | first page needs it: subscribe, read Today and Needs | [apps/web/src/banneret/relayFeedStore.ts:459-468] |
| Watched                        | subscribed                       | last page leaves: drop older pages, unsubscribe      | [apps/web/src/banneret/relayFeedStore.ts:469-487] |
| Revision changed while watched | feed event with a new `revision` | refetch Today and Needs                              | [apps/web/src/banneret/relayFeedStore.ts:444-450] |
| Read failed                    | no answer                        | keep the last copy, set `unreachable`                | [apps/web/src/banneret/relayFeedStore.ts:271-274] |

Everything is in memory except the visit record and the active workspace choice.

## Interactions

| Call or event                                                                  | Direction                    | Shape                                              | Source                                                                                                    |
| ------------------------------------------------------------------------------ | ---------------------------- | -------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `GET /relay/v1/today[?since=<UTC>]`                                            | Hub server → relay, signed   | `Today`                                            | [relay internal/hub/enrolment/server.go:219] [docs/banneret/relay-v1/openapi.yaml]                        |
| `GET /relay/v1/needs?cursor&limit` (1–100, default 50)                         | Hub server → relay, signed   | `NeedsPage`; 503 when any needs source is unread   | [relay internal/hub/enrolment/needs.go:333-350]                                                           |
| `GET /relay/v1/feed`, `/graveyard`                                             | Hub server → relay, signed   | `FeedPage`, `GraveyardPage`                        | [relay internal/hub/enrolment/server.go:225-226]                                                          |
| `POST /relay/v1/hooks/{sourceId}`                                              | outside sender → relay, HMAC | generic alarm JSON; 204                            | [docs/banneret/relay-v1/README.md:946-964]                                                                |
| `GET /relay/v1/events`                                                         | relay → Hub server           | `needs.changed {at, count}`, `mention`, `reset`, … | [docs/banneret/relay-v1/README.md:34, 882-887] [docs/banneret/relay-v1/examples/event-needs-changed.json] |
| `banneretRelay.feed` stream, `.today`, `.needs`, `.feedPage`, `.graveyardPage` | web → Hub server             | WebSocket RPC                                      | [apps/web/src/banneret/relayFeedStore.ts:37-64]                                                           |

Server timers: snapshot head reread every 60 s without a hint; event stream retry 2 s up to 60 s; idle cut at 75 s;
connect timeout 10 s; machine labels reread at most every 60 s [apps/server/src/banneret/relay/RelayFeed.ts:106-113].

Flow, opening Today:

1. The page mounts; `useEnterpriseFeed` resolves the active workspace, its relay and a `configured` join
   [apps/web/src/banneret/useEnterpriseFeed.ts:30-55].
2. The client computes `since` from the visit record and saves the open [apps/web/src/banneret/relayFeedStore.ts:247-265].
3. The Hub server calls `GET /today` signed as this machine's person [apps/server/src/banneret/relay/RelayFeed.ts:827-834].
4. The relay builds Needs for the person, then the other blocks, filters them by what the person may see, and cuts
   each to 20 [relay internal/hub/enrolment/needs.go:381-445].
5. The Hub server reshapes the answer field by field and returns it; the page draws it.

## Mechanism and shipped defaults

| Setting or rule               | Kind               | Shipped value                                                                                                     | Where it is set                                                              | Source                                                                                                                                                                                  |
| ----------------------------- | ------------------ | ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sections shown                | mechanism          | Those the relay advertises; before capabilities are first read, every section shows with its last-known state     | relay capabilities                                                           | [apps/web/src/banneret/relayFeed.logic.ts:183-190]                                                                                                                                      |
| Block size                    | safety             | 20 items                                                                                                          | relay constant                                                               | [relay internal/hub/enrolment/needs.go:23]                                                                                                                                              |
| Needs page size               | safety             | 1–100, default 50                                                                                                 | relay                                                                        | [relay internal/hub/enrolment/needs.go:68]                                                                                                                                              |
| Feed files                    | safety             | latest 100 entries                                                                                                | relay                                                                        | [docs/banneret/relay-v1/README.md:751]                                                                                                                                                  |
| Needs classes per kind        | policy, hard-coded | table above                                                                                                       | relay contract                                                               | [relay internal/hub/contract/relay-v1/types.go:474-486]                                                                                                                                 |
| Stuck rules and priority      | policy, hard-coded | 7 rules, fixed order                                                                                              | relay                                                                        | [relay internal/hub/relayviews/relayviews.go:257]                                                                                                                                       |
| Visit gap                     | fixed in code      | 30 minutes                                                                                                        | web                                                                          | [apps/web/src/banneret/relayFeedStore.ts:257]                                                                                                                                           |
| Working now states            | fixed rule         | working and waiting only                                                                                          | web and relay                                                                | [relay internal/hub/relayviews/relayviews.go:315] [apps/web/src/banneret/today.logic.ts:101-107]                                                                                        |
| Stuck fold cutoff             | mechanism          | none in the Hub: it folds only when the relay sends `foldAfterSeconds`                                            | relay `stuckFoldSeconds`, 1 to 31536000, optional                            | [relay internal/hub/enrolment/needs.go:424-426] [relay internal/hub/config/config.go:185-186] [docs/banneret/relay-v1/README.md:236-239] [apps/web/src/banneret/today.logic.ts:139-151] |
| Stuck fold cutoff             | default            | 7 days (604800 seconds), enabled in the shipped relay configuration and removable or replaceable per installation | relay `stuckFoldSeconds`                                                     | [Relay configuration fragment](../../banneret/template-pack/relay-defaults.json)                                                                                                        |
| Stuck board filter            | mechanism          | shown with more than one board                                                                                    | web                                                                          | [apps/web/src/banneret/today.logic.ts:153-159]                                                                                                                                          |
| Health source name            | mechanism          | none: a source with no name from the relay is named by its id spoken aloud                                        | relay: optional `label` on a health source in `hub.json`, 1 to 80 characters | [relay internal/hub/config/config.go:31-35, 524] [relay internal/hub/enrolment/alarms.go:135-160] [apps/web/src/banneret/today.logic.ts:125-132]                                        |
| Health sources                | mechanism, opt-in  | none (no Health block)                                                                                            | `healthSources` in `hub.json`, at most 20                                    | [relay internal/hub/config/config.go:166, 488-496]                                                                                                                                      |
| Dashboards                    | mechanism, opt-in  | none                                                                                                              | `dashboards` in `hub.json`, at most 32, https only                           | [relay internal/hub/config/config.go:488-503]                                                                                                                                           |
| Critical alarm recipients     | default            | holders of the role template named `founder` when unset (code literal); empty list = nobody                       | `criticalRecipients`                                                         | [relay internal/hub/enrolment/needs.go:266-268]                                                                                                                                         |
| Alarm hook limits             | safety             | 1 MiB body, 60 per source per minute, ±300 s timestamp, 20 active per source, 100 total                           | relay                                                                        | [docs/banneret/relay-v1/README.md:936, 952-954]                                                                                                                                         |
| Waiting threads count         | safety             | only machines heard within 90 s                                                                                   | relay                                                                        | [relay internal/hub/store/relay_team.go:18]                                                                                                                                             |
| Health, Team, Pool visibility | mechanism          | `hub.health`, `hub.team`, `hub.pool` permissions                                                                  | relay roles                                                                  | [apps/web/src/banneret/useEnterpriseFeed.ts:60-62]                                                                                                                                      |

## Known gaps

- A workflow question from a run with no agent thread cannot be tied to a workspace, so Needs you does not list it. A tool call held for a workflow step has no link to its run, and Workflows does not draw company approval cards. → [#587](https://github.com/CoreosG/banneret-hub/issues/587).
- The Needs page always shows four filters, even with three items. → [PRD-UI-ux-guide](../prd/PRD-UI-ux-guide.md) R4.
- The relay's own web pages still store one last-visit time per person (`visits` table), and the GitHub poll reads the oldest one. → [PRD-RELAY-no-visit-records](../prd/PRD-RELAY-no-visit-records.md).
- Needs classes, stuck rules and the relay's built-in health lines are fixed in code. → PRD-PLUG-neutral-1-provider-seams (see [providers](providers.md)).
- Pool requests reach Needs only for holders of the role template named `founder` (a role name used as a power); critical alarms default to the same role name. → PRD-PLUG-neutral-1-provider-seams.
- Planned, not built: Focus mode, one view across the workspaces a person opts in. → [Focus mode issue](https://github.com/CoreosG/banneret-hub/issues/590).

## Decisions

- [UI-01 No tracking of human activity](../decisions/UI-01-no-human-activity-tracking.md)
