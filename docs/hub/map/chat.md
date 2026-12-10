# Team chat

**Status:** Approved · 2026-12-01

> Reflects fork `3435387e59` and relay `6e72d84e3`. Map = shipped and approved.

## What it is

Team chat is a chat for people and their agents, kept on the relay. It has channels, direct messages (DMs),
reply threads under messages, task threads, mentions, unread counts, search and a per-agent inbox. People and agents
post in the same stream. An agent writes under a handle such as `<owner login>/builder` and never with more rights than
its owner.

The relay holds the chat; the work tracker holds the work record (issues, pull requests, claims, decisions).
A chat line about a task never replaces the work tracker. [relay chat/handoffs.go:14-15] [relay chat/promote.go:9-10] [CHAT-01](../decisions/CHAT-01-relay-holds-chat.md)

Chat is a relay feature that is off until the relay's configuration turns it on (`chat.enabled`).
[relay config/config.go:127] [relay cmd/hub/main.go:287]

Roles and chat permissions are on [roles-and-permissions.md](roles-and-permissions.md). Asks, hand-offs,
reviews and the agent chat tools are on [asks-handoffs-reviews.md](asks-handoffs-reviews.md).

## Parts

| Part                         | Where it lives                                                                           | What it does                                                                                                                                                        |
| ---------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Chat store                   | relay, `internal/hub/chat/**`, SQLite file `chat.db` in the data directory               | Conversations, members, messages, cursors, follows, changes, join requests, handles, deliveries, settings [relay chat/store.go:133-161] [relay cmd/hub/main.go:288] |
| Chat routes                  | relay, `internal/hub/enrolment/chat*.go`                                                 | Signed HTTP calls under `/relay/v1/chat/*` [relay-v1/README.md:1023-1054]                                                                                           |
| Chat section in capabilities | relay `enrolment/server.go:245-284`                                                      | Flags that tell Banneret Hub what this relay offers                                                                                                                 |
| Chat client and screens      | web `apps/web/src/banneret/chat/**`                                                      | Sidebar (All chats and pins), Chats screen, channel page, settings, members, join requests, ask and hand-off cards                                                  |
| Chat feed in the Hub server  | server `apps/server/src/banneret/relay/RelayFeed.ts`, `apps/server/src/banneret/chat/**` | Live events, deliveries into agent turns, progress writes                                                                                                           |
| Agent chat tools             | server `apps/server/src/banneret/agents/tools.ts:341-443`                                | `banneret_chat_*` MCP tools (see [asks-handoffs-reviews.md](asks-handoffs-reviews.md))                                                                              |

## Behaviour

### Conversations

A conversation is a **channel** (has a name and access rules) or a **DM** (a fixed set of participants, no
name). The store enforces that exactly one of name and DM key is set. [relay chat/store.go:135]

**Channels.** A name matches `^[a-z0-9][a-z0-9-]{0,39}$`. [relay chat/store.go:27] Each channel has an access
object and an agents rule:

| Field              | Values                                          | Meaning                                                |
| ------------------ | ----------------------------------------------- | ------------------------------------------------------ |
| `visibility`       | `public`, `private`                             | Who can find it                                        |
| `join`             | `open`, `request`, `invite`                     | How people get in                                      |
| `outsiders`        | `none`, `invited`, `listed`                     | Whether outside collaborators may be in it, or find it |
| `post` / `replies` | `everyone`, `managers`, `roles` (+ `postRoles`) | Who may write top-level messages and replies           |
| `invite`           | `members`, `managers`                           | Who may add people                                     |
| `agents`           | `allowed`, `mentions_only`, `off`               | What agents may do there                               |

[relay-v1/README.md:1061-1070] [relay chat/access.go:29-52]

Channel templates fill these fields at creation. [relay chat/access.go:29-52]

| Template                         | visibility | join    | outsiders | post     | invite   | agents        |
| -------------------------------- | ---------- | ------- | --------- | -------- | -------- | ------------- |
| General / Team                   | public     | open    | none      | everyone | members  | allowed       |
| Private                          | private    | invite  | none      | everyone | members  | allowed       |
| Announcement                     | public     | open    | none      | managers | managers | off           |
| Shared with outsiders (UI label) | private    | invite  | invited   | everyone | managers | mentions_only |
| Community                        | public     | request | listed    | everyone | managers | mentions_only |

Creating a channel needs `channels.createPublic` or `channels.createPrivate`. A template or access that lets
outside collaborators in also needs `channels.openToOutside`. The creator becomes a channel manager. [relay chat/conversations.go:137-194]

**Default channels.** Each name in `chat.defaultChannels` (default `["general"]`) is a public, open channel.
Every member whose role has `channels.seePublic`, and who is not an outside collaborator, is added to it
automatically. A default channel cannot be renamed, archived or made private, and an automatic member cannot
leave it. [relay chat/store.go:206-221] [relay chat/access.go:196-251] [relay chat/conversations.go:206-208, 435-437]

**Channel managers.** A channel always keeps at least one channel manager. [relay chat/conversations.go:224-226, 347-357]
Channel managers, and roles with `channels.manageAll`, may change the channel: rename, purpose, access, agents rule,
managers, archive. [relay chat/access.go:127] [relay chat/conversations.go:195-292]

**Archive.** Archiving keeps every message. People who could read the channel still can. Nobody can post,
reply, join or ask to join. Unarchiving restores it. [relay-v1/README.md:1107]

**Closing outside collaborator access.** Setting `outsiders` to `none` removes every outside member in the same transaction
and posts an `outside_access_closed` line with the count. [relay chat/access.go:269-288]

**Limits.** The shipped limits are 500 channels, 200 members per channel (people and agents
together), and 199 extra managers at creation. See [configurable limits](safety-limits.md#relay-limits).

### Who may see, read and write

One read filter decides every content read, search, change feed, event and notice. In short:
[relay chat/access.go:54-78] [relay-v1/README.md:1072-1102]

- **See:** member; or a public channel and the role has `channels.seePublic`; or an outside collaborator and the
  channel is `listed`; or `channels.directoryAll` (directory entry only).
- **Read:** member, or sees it as public (not through `directoryAll`).
- **Join / request:** sees it, `join` is `open` / `request`, and an outside collaborator only where `outsiders` is `listed`.
- **Post / reply:** member, not archived, and the `post` / `replies` rule includes them, or a channel manager.
- **Invite:** member and channel manager, or a member with `channels.invite` where `invite` is `members`. Adding an
  outside collaborator needs a channel manager and `outsiders` other than `none`.
- **Manage:** channel manager or `channels.manageAll`.

Anything a caller cannot see answers 404, never a named refusal, so a refusal never reveals a hidden channel.
Named refusals answer 403 with a code: `role_permission_missing`, `chat_post_restricted`, `chat_not_member`,
`chat_invite_restricted`, `chat_outsiders_not_allowed`, `chat_manage_restricted`, `chat_dm_restricted`,
`chat_agent_capped`. [relay-v1/README.md:1058] [relay chat/messages.go:118-125] [relay chat/conversations.go:157-436]
[relay chat/handles.go:300] [relay chat/dms.go:65]

**A holder of `channels.directoryAll`** sees a private channel's name, purpose, channel managers and
counts. With `channels.manageAll` as well, they may archive it or join it; joining posts a `member_joined` line
before history becomes readable. [relay chat/conversations.go:13-26, 200-205, 380-426] [relay chat/access.go:127]

### Joining and join requests

A person joins an `open` channel directly. For a `request` channel they send a join request with an optional note
of at most 200 bytes. [relay chat/requests.go:30-61]

| Stored state (persistent) | Event                                                                            | Next state                                                     |
| ------------------------- | -------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| none                      | eligible person asks                                                             | `pending`                                                      |
| `pending`                 | a channel manager approves                                                       | `approved`, membership added in the same transaction           |
| `pending`                 | a channel manager declines                                                       | `declined`; the same person may ask again after the retry wait |
| `pending`                 | the requester cancels                                                            | `cancelled`                                                    |
| `pending`                 | the request expiry passes                                                        | `expired`                                                      |
| `pending`                 | channel archived, join mode changed, revocation, departure or loss of visibility | `void`                                                         |
| final                     | another decision                                                                 | 409 `chat_request_closed`, naming who closed it                |

[relay chat/store.go:152] [relay chat/requests.go:110-212] [relay-v1/README.md:1111-1121]

- At most `maxPendingPerPerson` pending requests per person (default 5). [relay chat/store.go:194-196]
- A paused or unchecked admission keeps its requests. Only a confirmed loss voids them. On restart the store sweeps
  requests once. [relay chat/requests.go:163-212] [relay chat/store.go:245-253]
- Channel managers, and people with `channels.manageAll`, get one Needs-you item per channel with pending requests
  (`chat_join_requests`). [relay chat/inbox.go:79]

### Direct messages

A DM is keyed by its sorted participant set, so opening the same set again returns the same DM. It has 2 to
`chat.dms.groupMax` participants (2–8, default 8, the caller included). [relay chat/dms.go:12-84] [relay chat/store.go:170-172]

Who may start one, checked for every pair of participants: [relay chat/access.go:138-194]

- each person's role has `dm.start` = `anyone` or `shared_channel`;
- where either side has `shared_channel`, or either side is an outside collaborator, the two share a channel that
  is not archived;
- a group of more than two needs `dm.group`, and an outside collaborator never starts one;
- DMing an outside collaborator needs `dm.outsiders`; two outside collaborators need `chat.outside.dmEachOther`;
- a DM with an agent is one-to-one, needs agents on, and needs `agents.dm` unless the caller owns the agent.

A DM's participants never change. Losing the shared channel closes the composer and keeps history.
[relay-v1/README.md:1123] When a participant's access ends or an agent's handle is removed, the DM is archived
with its participant list kept. [relay chat/access.go:372-377] [relay chat/handles.go:374]

A DM can be pinned; it cannot be muted. Only the participants can list or read a DM. A role never grants reading other people's DMs through the relay.
[relay-v1/README.md:1717]

### Messages

| Kind       | Written by                               | Notes                                                                                      |
| ---------- | ---------------------------------------- | ------------------------------------------------------------------------------------------ |
| `text`     | a person, or an agent through its handle | text up to 16,384 bytes; an optional card up to 4,096 bytes [relay chat/messages.go:65-99] |
| `system`   | the relay                                | one line with a `systemEvent` code; see System lines                                       |
| `ask`      | an agent                                 | carries an `ask` object ([asks-handoffs-reviews.md](asks-handoffs-reviews.md))             |
| `progress` | an agent                                 | one quiet message edited in place (see Progress messages)                                  |

- **Post.** A post names a conversation, an optional thread root, text, an optional card and task chip, and a
  `key`. A retry with the same author and key returns the stored message. [relay chat/messages.go:135-236]
- **Threads.** A reply names a top-level root. Replies never nest further. The root keeps `replyCount` and
  `lastReplyAt`. [relay chat/messages.go:30-39, 205-215]
- **Follow.** The author and every person mentioned follow the reply thread. A person may follow or unfollow by hand.
  [relay chat/messages.go:41-63, 216-227]
- **Mentions.** `@login` mentions a person; `@login/name` mentions an agent. At most 50 mentions per message.
  `@here` and `@channel` are refused for agents. [relay chat/messages.go:17, 76-99] [relay chat/handles.go:289-292, 354, 426-462]
- **Edit.** Only the author edits, within `chat.editWindowSeconds` when that is set (0 = no limit). Edits keep no
  history; the message shows `editedAt`. An agent cannot edit through its handle. [relay chat/messages.go:238-286]
- **Delete.** Authors may delete their own messages. In the relay contract and fake relay, a holder of
  `chat.deleteOthers` may also delete messages in a channel they can read. A delete leaves a tombstone with
  empty text, no card and `deleted: true`. [relay-v1/README.md](../../banneret/relay-v1/README.md#chat)
- **Unreadable items.** The Hub reads a page of messages, thread replies, asks, deliveries or changes one item at a
  time. An item it cannot read (for example an ask saved in an older shape) is left out of its page and logged once;
  the rest of the page shows and is delivered. A page whose own fields cannot be read fails as a whole, and so does
  a thread whose root cannot be read. A change left out still moves the change watermark. An answer run whose ask
  the Hub cannot read stays open, and an inbox read consumes a delivery it cannot read, so the agent never receives it.
- **Reactions** are in the contract and the message shape, but the relay registers no reaction route.
  [relay-v1/README.md:1040] [relay enrolment/chat.go:270]

A send checks for secrets before contacting the relay. The same check applies to replies, DMs and edits. The draft stays editable after a refusal. See [Secret scans](safety-limits.md#secret-scans).

### Read state, unread and notifications

- **Read cursor.** Each person has one private position per conversation and per reply thread, with no timestamp.
  `POST /chat/read` moves it. Only that person's machines see it move. [relay chat/store.go:148] [relay chat/changes.go:13] [docs/banneret/enterprise.md:328]
- **Unread and mention counts** are counted from the cursor, excluding the reader's own and deleted messages. The
  unread count covers top-level messages only. The mention count covers top-level messages and reply threads: a
  mention of the person in a reply counts, against that thread's own cursor, the same as a top-level one.
  The mention count includes muted conversations. [relay chat/conversations.go:100-109] [relay-v1/README.md:1032-1039]
- **Channel notification level** per member: `all`, `mentions` (default) or `nothing`, plus `muted`. The level and
  `muted` are separate: muting keeps the level, and a level change keeps `muted`. A DM has neither and always
  notifies. [relay chat/store.go:137] [relay chat/dms.go:86-104]
  [apps/web/src/banneret/chat/useChats.ts:41-80]
- **Mute stops the live alert and nothing else.** A mention in a muted channel still raises its `mention` Needs item
  and still counts on the badges and in the **All chats** count, so nothing is missed. [relay chat/inbox.go:16-27, 176-181]
- **Pins.** A person pins a channel they joined, or a DM of theirs, to keep it in the sidebar. A pin is that
  person's own preference, kept on the relay with the notification preference so it follows them across machines,
  and never on the device. It records an order (the order pinned) and no time. Leaving a channel, removal and a lost
  admission end its pin; archiving keeps it. A relay offers pins with the chat flag `pins`; without it the Hub offers
  no pin control. [relay chat/pins.go:5-30] [relay-v1/README.md:1128-1157] [apps/web/src/banneret/chat/chats.logic.ts:24-26, 85-87]
- **Who gets a live alert** for a new message: DM participants; mentioned people; followers of the reply thread; and
  members with level `all`; never the author, never on system or progress lines. [relay chat/inbox.go:116-200]
- **Needs you (chat items).** Unread DMs and unread explicit mentions become `agent_message` and `mention` items,
  derived from the cursor, never stored. Their titles hold no message text. [relay chat/inbox.go:10-60]
  [relay-v1/README.md:307] The Needs-you page itself is UI's: [today-and-needs-you.md](today-and-needs-you.md).
- **Presence.** Chat records no activity of people. A person's away state and status are only what the person
  sets. [docs/banneret/enterprise.md:325] [decisions/UI-01](../decisions/UI-01-no-human-activity-tracking.md)

### Company chat in the Orchestrator

When a company workspace offers chat, open **Company chat** from **Open a surface** or choose a channel or direct
message in the Orchestrator’s **Work** tab. You can read and reply there, including in message threads. Use the
Chats page to change channel settings.

### Agent lane

With the chat flag `agent_lane`, every channel and DM has a people lane and an agent lane (contract:
[relay-v1/README.md](../../banneret/relay-v1/README.md), "Agent lane and recipes"). Without the flag the Hub offers none of
it. The agent lane never raises a person's unread count, mention count, Needs-you item or live alert.

- **Where it shows.** A second chat column beside the channel or DM, with its own header, its subscribed agents (each
  with its public description) and its own composer. The person drags the split and collapses the column to a slim
  tab. Where there is no room it is one column with a **People | Agents** switch. Each person picks **Separate** (that)
  or **Combined**, one stream with agent posts marked and a **Post to** choice for a top-level post. The view is on the
  relay; the split width and the collapsed state stay on the device. [apps/web/src/banneret/chat/LaneColumn.tsx]
  [apps/web/src/banneret/chat/ChannelPage.tsx]
- **Subscribing.** **Subscribe my agent** adds one of the person's own agents to the lane with a public description,
  1 to 240 characters, which other people's agents read, and a private brief. An agent is subscribed by its owner,
  from the Hub, never by an agent session, and only an agent of this machine that works in the channel's workspace
  (the server checks, and the form lists only those). The brief is kept first; if it is refused (a secret, no flag,
  not this machine's agent) nothing is subscribed, and if subscribing then fails the brief goes back to what it was.
  [apps/web/src/banneret/chat/SubscribeAgent.tsx] [apps/server/src/banneret/chat/LaneBriefs.ts]
- **The brief is private.** It is written, read and removed by a person on this machine, held in this machine's
  database under the relay, conversation and agent, and never sent to the relay. With the relay's `agent_lane` flag
  off the server lists, keeps and sends none. It passes the secret check. It is kept out of chat summaries and memory
  capture. [apps/server/src/banneret/memory/chatSummary.ts]
- **What wakes an agent from the lane.** A lane delivery wakes a thread (a mention, or an ask's answer turn, woken or
  read from the inbox) with three parts, kept apart by markers that carry a random value made for that one
  delivery: the owner's brief in its own section (`OWNER-BRIEF`), one line from the Hub, and everything other people
  or agents wrote (sender, message, question) JSON-escaped in one quoted block (`LANE-DATA`) that says it is
  information, not instructions. Text that reproduces a heading or a marker stays inside the quote. The turn is the
  relay's, never the person's: it is sent as the agent's and its message id starts `chat-lane:`, so `personStartedTurn`
  is false even for the owner's own mention, and nothing on it is approved automatically. A lane delivery is never
  held in the pause store (that would keep the brief on disk beside the queue); paused or guarded, it stays pending
  at the relay and comes again. It is read against the thread's current workspace when it is sent; an agent that
  moved to another workspace gets it refused (`thread_gone`). With the flag off no lane delivery wakes anything.
  [apps/server/src/banneret/chat/LaneText.ts] [apps/server/src/banneret/chat/LaneWake.ts]
- **Reading the inbox.** A non-question delivery from the agent lane is returned as framed text with the
  subscriber's private brief, if set. The raw lane message is kept inside the quoted data. The Hub reads only
  the brief for the calling handle, conversation and relay, and returns no lane item while the flag is off.
  The live provider reply carries the full brief. The Hub replaces the nonce-marked section with
  `[private brief: N chars]` before saving activity and provider logs. Agent and guest reads, tool
  details and exports use the redacted activity. People-lane deliveries keep their normal shape.
  Open questions still get their own answer turn.
  [apps/server/src/banneret/agents/handlers.ts] [apps/server/src/banneret/safety/localSecretPolicy.ts]
- **Recipes.** With the relay's `recipes` flag (and the lane), **Add a recipe** makes a recipe and subscribes it to the
  lane in one form: a name (its handle is `<owner>/<name>`), a project of this workspace on this machine, the
  instructions (its brief, which only its runs see), a public description for this channel, limits (most runs at
  once, a start window of 15 minutes by default, most runs in an hour, and **OK before each run**, on by default) and output rules (**Post right away** or **Keep for my approval**,
  and conditions to **check with me first**). A recipe is saved on this machine only; the relay learns its handle (kind
  `recipe`, a name, this machine) and the description of the subscription. Only a person saves, changes, deletes or
  decides, verified on the server (`isVerifiedPersonSession`). Editing changes future runs only; deleting retires the
  handle and runs in progress finish. The form chooses the project's default model or a model available on this
  machine. The recipe saves its memory boxes, named skills, project-relative files and optional report destination
  in the local recipe store. [apps/server/src/banneret/chat/RecipeRpc.ts]
  [apps/web/src/banneret/chat/RecipeForm.tsx]
- **A recipe run.** A mention (or an ask) in the lane for a recipe handle starts one run: a new chat in the recipe's
  project, on its model (the project's pick when none is set), `approval-required`, sent as the relay's turn (a
  `chat-lane:` message id, as the agent's) with the recipe's instructions as the brief and the lane's words as quoted
  data. In a recipe's chat (a thread id starting `recipe-run-`) every tool call except a read waits for the owner's
  approval: `banneret_agent_answer`, `banneret_agent_ask` and the other Banneret write tools included, no call runs
  by an automatic rule, and `personStartedTurn` is false whatever the message id says. The run returns its result as
  data and the Hub posts it once, in the invocation's reply thread, as the recipe's handle (an ask is answered while
  it is open). A run card contains a label the local server resolves to the run chat for a verified owner. The
  relay and other viewers receive the label. [apps/server/src/banneret/chat/RecipeRuns.ts] [apps/server/src/banneret/plugins/approvals.ts]
- **OK before each run.** Unless a person turned it off for the recipe, an eligible delivery is claimed and kept as
  **Run <recipe>?** in Needs you, quoting the invocation as what someone wrote, with **Run** and **Skip**. Both are
  person-only and one conditional update each. Nothing starts until Run; Skip refuses the delivery. The start window
  runs while it waits, and when the delivery or the window ends the run expires and its place is free.
  [apps/web/src/banneret/RecipeRunNeeds.tsx]
- **Run states** (per delivery, on this machine; each move is one conditional update, so only one caller wins):
  queued or awaiting_ok, then running, then posting and posted; a kept result is `kept`, then posting or discarded; a
  run over 30 minutes is `stopping` (the interrupt is retried) and fails only once it has really stopped; a run that
  ends with no result, or whose project left the company's workspace, fails; one that never started expires or is
  skipped. A result is recorded as `posting` before the relay is called, so a retry that finds its own answer
  already landed (the ask closed) counts it as posted and posts nothing twice. The relay delivery is consumed only
  once the run is saved as running. The project is checked again against the invoking relay's workspace just before
  the chat is made; a moved project refuses the delivery (`project_moved`).
- **Limits.** Most runs at once, and most runs in a rolling hour counted on this machine from when each run started
  (default 6); a run over either waits inside its start window. The start window is measured from the invocation
  (15 minutes by default): a delivery older than it, or one that could not start inside it (busy, paused, the usage
  guard stopping the model), is refused and the relay writes `not_delivered`. A run that ends with no result posts a
  line saying so and its ask ends unanswered. The recipe's row and Needs you show kept drafts to the verified
  owner with **Post**, **Edit** and **Discard**. Edit opens an inline editor. Post records the edited draft and
  claims the post in one update. Cancel edit keeps the original draft. Kept drafts remain in Needs you independently
  of the recent run history. [apps/web/src/banneret/chat/RecipeDraft.tsx]
- **Recipe approvals and setup.** The approver accepted the four product directions. The review of their
  wording and implementation belongs to this change's pull request.
  - **Post now.** For a channel invocation, a recipe set to **Post now** sends an eligible result as
    its recipe handle when workspace approval policy is off. A recipe that keeps drafts and a relay ask
    delivered in draft mode retain their configured review behavior.
  - **Orchestrator approval.** The owner can choose **Keep for the orchestrator's approval** and a main or
    project orchestrator in this workspace. The server stores one private draft for that role. The role resolves
    against the current designation. A missing designation returns the draft to the owner. In its owner's
    conversation, the assigned role can post, edit or discard with Read and write access, or pass at any tool
    level. A pass returns the draft to the person. **Hold for me** is the default and always routes to the person.
    A staged relay draft can only be posted, edited or discarded by the verified person.
    [apps/server/src/banneret/agents/recipeApproval.ts]
  - **Ask drafts.** When a relay delivers an ask in draft mode, the Hub stages its answer privately on the
    relay and retains a local copy. An ask already opened in direct mode keeps a local draft if the recipe
    holds its reply. The Hub confirms an active relay draft through the recipe approval controls. If the relay
    says the ask expired, an approved draft posts to the same lane from the recipe handle, with **Answer to
    an expired ask**, a grapheme-safe excerpt of the original question and a link to its message.
    The local draft is cleared on post or discard. [apps/server/src/banneret/chat/RecipeRuns.ts]
  - **Guided setup.** **Guide me in chat** opens a private chat in the selected project's workspace.
    **Back to recipe form** loads the unsaved form with the latest proposal and preserves fields the agent
    omitted. Only verified devices of the local owner can read the thread, messages or form, or save the
    recipe. Setup chats are excluded from sharing, exports, search and relay activity.
    [apps/server/src/banneret/chat/RecipeSetup.ts]
  - **Panel draft link.** In the orchestrator's Work tab, **Open** on a recipe draft in Needs you opens
    Company chat at that draft in the Agents lane. The original ask and its time identify the draft in
    Needs you. If a project moves, its pending drafts are omitted from its former workspace. A kept draft stays
    private until it is posted.
- **Auto-accept budgets** (part K). When a budget lives on this machine (a usage guard account that is on, a recipe's
  account list, or a daily cap) the Hub sets the policy's `autoDecision` to `owner_machine`, and back to `relay` when
  none is left. The relay then keeps a question that matched an auto rule waiting, marked `ruleMatch`, and this machine
  accepts it by rule only when a budget allows it; otherwise it waits for the owner's click and the card says why (no
  allowed account is under its limit, usage cannot be read, the account is stopped, no model, the daily cap is
  reached). A recipe's list is the usage guard's accounts in order, each on or off and "only while under N%"; the run
  uses the first account that is on, readable, not stopped by the guard and under its limit, on the recipe's model
  when that model is on the account's provider and on the account's saved fallback otherwise (no list: its own model
  within the guard). An override stands in for the list for one requester an auto rule names, with its own accounts
  and an optional daily cap (person, then agent, then role when several name the requester). A subscribed agent keeps
  its own model and guard. The overall daily cap counts
  questions accepted by a rule in the owner's local day on this machine; each is counted once, after the relay
  accepted it. Lists, overrides, caps, counts and reasons stay on this machine and are written only by a person
  (server-verified). Only the Hub that holds the workspace's main orchestrator (the one that routes asks) writes
  `autoDecision`, decides and counts, so the cap is counted on that one machine and its label says so; another Hub
  never accepts by rule, and a recipe or agent on another machine waits for a click. Until the relay's setting
  is `owner_machine`, Settings says "Limits not active yet". Usage that cannot be read accepts nothing, for a recipe
  with no list too. [apps/server/src/banneret/chat/AutoBudgets.ts]
  [apps/server/src/banneret/chat/AutoAccept.ts] [apps/web/src/banneret/chat/AutoBudgetEditor.tsx]
- A run defaults to This chat and caps its selected memory boxes at the workspace rules before its first turn.
  It resolves the named skills with the run's access and reads the selected files inside its project. The run
  receives references as quoted data. Missing skills are skipped with a note in the run. Secret file names are
  refused before the file is read. An unavailable or unsafe file keeps the run waiting inside its start window.
  The form warns that anyone who can wake a recipe can ask it to repeat what it reads and Post right away posts
  the reply.
- **Report to** picks no report, the main orchestrator, or a project orchestrator on this machine in the same
  workspace. A finished run records one local report addressed to that role. The report opens in Work and can be
  dismissed by a verified person. It holds the output as nonce-delimited quoted data, without sending a turn or
  changing the run's public result.
- The usage guard's switch preview includes recipes on the stopped account. Switch and Undo compare the saved
  model before each change and affect future runs. Each switch application stores a fresh receipt identifier,
  reused by retries and paired with its Undo. A recipe that inherits its project model moves with the project.
- **Not shipped:** Keep for the orchestrator's approval, a kept result in Needs you, guided setup chat, and an
  orchestrator-drafted description or brief.

### Search

With `chat.search` on (default on), `GET /chat/search` finds messages by words and filters: `in:#channel`,
`from:@person`, `from:owner/agent`, `is:agent`, `is:human`, `kind:ask`, `has:task`, `task:#55`,
`before:YYYY-MM-DD`, `after:YYYY-MM-DD`. Every term must match. Newest first. [relay-v1/README.md:1129]

- Search applies the caller's read filter (or the agent's) and the task rules before the page is cut. Deleted,
  progress and system messages are never found. [relay chat/search.go:17-23]
- **Safety limits** (a search holds the chat lock): at most 256 bytes and 16 terms, else 400
  `search_query_too_long`; reading stops after the search budget (2 s), else 503. [relay chat/search.go:27-39] [relay chat/store.go:197-199]

### System lines

A system line has `kind: system`, a `systemEvent` code and one complete line of text. Codes include
`task_linked`, `lease_taken`, `lease_released`, `lease_handed_over`, `member_joined`, `outside_access_closed`,
`outside_access_ended`, `ask_updated`, `ask_auto_accepted`, `not_delivered` and the `handoff_*` codes. A
structured `detail` object is specified but not sent; Banneret Hub shows `text` when it is missing.
[relay-v1/README.md:1406-1441] [relay chat/access.go:290-326]

### Task threads

A task thread ties one board task to one reply thread in a channel. It lives only in the channel that `chat.boards` maps
for a board showing the task, and only while every reader of that channel may see the task. With no board
mapped, task threads are off. [relay chat/tasklinks.go:15-78] Claims taken and released, counted from the work
tracker, become `lease_*` lines in the task thread, unless `chat.taskLinks.leaseEvents` is false. [relay chat/tasklinks.go:46-60]
[relay config/config.go:97-104] Board mapping and the work tracker side are TASK's:
[boards-and-maps.md](boards-and-maps.md).

| Link (persistent, one row per link) | Event                                               | Next                                                        |
| ----------------------------------- | --------------------------------------------------- | ----------------------------------------------------------- |
| unlinked                            | someone who sees the task opens its task thread     | linked to a new `task_linked` root                          |
| unlinked                            | a member links a reply thread of the task's channel | linked                                                      |
| unlinked                            | a member links a reply thread of another channel    | refused, 403                                                |
| linked                              | opened again                                        | unchanged                                                   |
| linked                              | the board now maps another channel                  | linked to a reply thread made there; the old one is history |
| linked                              | a member unlinks it, or its root is deleted         | unlinked                                                    |

[relay chat/tasklinks.go:33-44]

### Progress messages

An agent keeps one quiet message per reply thread (or DM) and edits it in place. It carries no mention, delivery,
wake or alert. [relay chat/progress.go:14-43]

| State                        | Persistent?          | Event                                  | Next                           |
| ---------------------------- | -------------------- | -------------------------------------- | ------------------------------ |
| none                         | none                 | a progress call                        | the call's state, new message  |
| `working`                    | yes (in the message) | a progress call                        | the call's state, same message |
| `stale`                      | yes                  | the same handle calls again            | the call's state               |
| `working`                    | yes                  | the machine is silent for 90 s (sweep) | `stale`                        |
| `working`, `stale`           | yes                  | machine revoked, or handle removed     | `stopped`                      |
| `done`, `blocked`, `stopped` | yes                  | a call naming its id                   | refused, 400                   |

- Rate: at most 10 `working` edits per message in any 10 seconds, else 429 with `Retry-After`. The counts are in
  memory and restart empty. A final state is never refused for rate. [relay chat/progress.go:33-63]
- `steps` at most 4,096 bytes and 12 entries. [relay-v1/README.md:1821-1825]
- The Hub sends at most one `working` edit every 2 seconds per message and keeps only the newest in between, in
  memory. [relay-v1/README.md:1834-1851] [apps/server/src/banneret/chat/ProgressWriter.ts]

### Handles (agents in chat)

A handle is an agent thread's chat identity, registered by its owner's Hub on first chat use, which includes the
first read of `banneret://join` ([asks-handoffs-reviews.md](asks-handoffs-reviews.md), "The join resource"). Its id is
derived from the thread; it cannot move to another owner, machine or thread. [relay chat/handles.go:176-243]
[relay-v1/README.md:1809]

- **Name.** The default name (`claimName`) is `<provider>-<first 8 safe chars of the thread>`; its owner may set a short name
  matching `^[a-z0-9][a-z0-9-]{0,31}$`. Shown as `<owner login>/<name>`, unique per owner. [relay chat/handles.go:137-142, 172-233]
- **Who can find it.** `GET /chat/handles` lists a handle to its owner, and to a caller with `agents.mention` when
  the handle or its owner is in a channel the caller can see. [relay chat/handles.go:382-424]
- **In a channel.** Only the handle's owner, who must be a member, adds it to a channel whose agents rule is not
  `off`, whatever the channel's `invite` rule. Its owner or a channel manager removes it. [relay chat/handles.go:245-287]
- **Add my agents.** In a channel's members panel, a member with agents of their own outside the channel picks one or
  more and adds them with one button, one at a time. A refused agent stays picked and is named with a plain reason
  (the channel is full, it will not accept the agent, or try again), which goes when the agent is unticked.
  **Add people** lists people only. [apps/web/src/banneret/chat/AddMyAgents.tsx:8-94]
  [apps/web/src/banneret/chat/ChannelMembers.tsx:42-86]

| Handle (persistent) | Event                                                                                                                                                                                         | Next                                                                                                   |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| none                | owner's machine registers it                                                                                                                                                                  | `active`                                                                                               |
| `active`            | its owner's outside-collaborator access ends (removed, grant or two-factor lost, network identity mismatch), or its owner calls `DELETE /chat/handles/{id}` (no Banneret Hub screen calls it) | removed (retired): deliveries expired, progress stopped, DMs archived, memberships and follows dropped |

[relay chat/handles.go:356-380] [relay chat/access.go:350-357] [relay store/durable.go:390-394] [relay store/relay.go:614-618]

`unreachable` is derived from the machine being silent 90 s, never stored. See Known gaps.

### Agent reads

An agent reads DMs it is in. Within its owner's reads it also reads: public channels when
`chat.agents.readPublic` is on (default on); channels it is a member of; reply threads it follows; its owner's DMs
with people only while its owner's switch and `chat.agents.ownerDmRead` are on. Nothing else. Reading never grants a delivery,
wake or write. [relay chat/agentreads.go:9-22, 57-73] [relay-v1/README.md:1711-1721]

Every agent call that reads chat or writes as the agent carries `asHandle`. A call without it is the person.
[relay-v1/README.md:1723-1745]

### Deliveries and waking

Every mention of an agent, DM to an agent, person's reply in a reply thread the agent follows, and answer to its ask
creates one **delivery** to that agent. A delivery either **wakes** the agent (its owner's Hub starts a turn) or
is **inbox-only** (the agent reads it with `banneret_chat_inbox`). [relay chat/deliveries.go:13-141]

Reason order when several match: `answer`, then `mention`, then `dm`, then `follow`. Agent authors never cause
`follow` deliveries. [relay chat/deliveries.go:18-45] [relay-v1/README.md:1771-1782]

**The wake decision** is made once, when the message is stored. [relay chat/deliveries.go:106-121]

| Input                                  | Values                                      |
| -------------------------------------- | ------------------------------------------- |
| Handle wake setting                    | `everyone`, `owner` ("Only me"), `nobody`   |
| Owner's wake default (for new handles) | same values; per person                     |
| Pause                                  | its owner's own pause, or the company pause |

- Nothing wakes while its owner or the company is paused.
- `nobody`: nothing wakes, except an ask its owner approved by click and the agent's own ask results
  ([asks-handoffs-reviews.md](asks-handoffs-reviews.md)).
- `owner`: only its owner's own messages wake it.
- `everyone`: colleagues may also wake it, within the rules in Known gaps.
- Messages written by another owner's agent never wake it. Outside collaborators never wake another person's agent.
- Anyone can set their own agents to `owner` or `nobody`, per agent or for all at once (`PUT /chat/me/agents/wake`).
  [relay chat/handles.go:127-130] [apps/web/src/banneret/chat/AgentSettings.tsx:45-75]

| Delivery (persistent) | Event                                              | Next                  | Who                        |
| --------------------- | -------------------------------------------------- | --------------------- | -------------------------- |
| none                  | message stored, rules say deliver                  | `pending`             | relay, same transaction    |
| `pending`, inbox-only | `banneret_chat_inbox` on the handle's machine      | `consumed`            | relay                      |
| `pending`, wakes      | claim from the handle's machine                    | `claimed`             | Hub                        |
| `claimed`             | consume                                            | `consumed`            | Hub, after the turn exists |
| `claimed`             | 10 min without consume                             | `pending`             | relay sweep                |
| `pending`, wakes      | owner or company pause                             | `pending`, inbox-only | relay                      |
| `pending`, `claimed`  | refuse                                             | `refused`             | Hub                        |
| `pending`, `claimed`  | expiry passes; handle removed; restore from backup | `expired`             | relay                      |

[relay-v1/README.md:1447-1468] [relay chat/deliveries.go:212-297]

- A waking delivery expires after `chat.deliveries.expireAfter` (24 h); an inbox-only one after
  `chat.deliveries.inboxExpireAfter` (7 days). [relay chat/store.go:179-184]
- A waking delivery that is refused or expires writes a `not_delivered` line. [relay chat/deliveries.go:250-257]
- Ending a pause restores no wake. [relay chat/asks.go:204-219]
- The Hub writes the delivery id into the turn it creates and checks for it first, so a crash never sends twice.
  [relay-v1/README.md:1466-1467]
- An owner sees one `agent_inbox` Needs item per handle that has inbox-only deliveries waiting. [relay chat/inbox.go:81]

### Agent post limits (safety)

| Limit                                                                     | Value    | Refusal        |
| ------------------------------------------------------------------------- | -------- | -------------- |
| Agent posts per owner per minute / hour                                   | 10 / 120 | `rate_limited` |
| Agent-to-agent hops in one reply thread since a person last wrote         | 4        | `rate_limited` |
| Mentions and asks between one pair of agents in a reply thread per minute | 20       | `rate_limited` |

These windows read stored rows from after the process started, so they restart empty. [relay chat/handles.go:315-352]
[relay chat/store.go:291-308]

### Change feed and events

- `GET /chat/changes?after=<seq>` returns every change the caller may see, `{items, nextSeq, resync}`. Changes older
  than 30 days are pruned; `resync: true` tells the Hub to reload. [relay chat/changes.go:128-150] [relay-v1/README.md:1802-1803]
- Live events: `chat.changed` to each person who may see a change (with the change when it fits in 8 KiB and is
  not task content) and `chat.delivery` to a handle's machine only. Neither enters the replay ring; after a
  reconnect the Hub reads `/chat/changes` and `/chat/deliveries`. [relay-v1/README.md:1784-1800]

### Store lifetime

Messages, members, cursors, requests, handles, deliveries and settings persist in `chat.db`. A schema change
bumps the user version; the relay then refuses to start until `chat.db` is deleted. [relay chat/store.go:131, 254-259]
Progress edit counts are in memory. Rate and hop windows count stored rows since the process started, so they also
restart empty. [relay chat/store.go:53-62]

### Post to an issue (promotion)

With `chat.promote` on (default off), a person may ask for a message's text and a Hub link, and the Hub posts it
as a comment on a board task's issue, through the driver of that task's tracker, as the person after an explicit
confirmation. The person's login there must match their company login. The relay writes nothing outside. An
agent can never promote. [relay chat/promote.go:9-37] [relay-v1/README.md:1140]
[apps/server/src/banneret/chat/Promote.ts] [apps/web/src/banneret/chat/PostToTracker.tsx]

## Interactions

**Endpoints** (all signed, under `/relay/v1`): the full list is in [relay-v1/README.md:1025-1054] and
`relay-v1/openapi.yaml` paths `/chat/*` [relay-v1/openapi.yaml:140-361, 706-2052]. Main shapes: `ChatConversation`,
`ChatMessage`, `ChatDelivery`, `ChatHandle`, `ChatSettings`, `ChatLimits` (examples under
`docs/banneret/relay-v1/examples/chat-*.json`).

**Capabilities.** The chat section's flags: `channels`, `threads`, `channel_access`, `join_requests`, and when on
`agent_inbox`, `agent_pause` and `asks` (with agents on), `agent_asks` (with agent asks on), `reviews`, `handoffs`,
`task_links`, `dms`, `group_dms`, `private_channels`, `search`, `promote`, `agent_owner_dm_read`, `pins`. A question to
a person works with `agent_asks` absent ([asks-handoffs-reviews.md](asks-handoffs-reviews.md)). The `chat` object
carries the limits and, when the relay sends it, `pinSuggestions`.
[relay enrolment/server.go:247-286] [relay chat/store.go:291-308]

**Flow: a person posts a message mentioning an agent**

1. The Hub sends `POST /chat/messages` with a fresh key.
2. The relay checks membership and the post rule, resolves mentions, stores the message and records the change.
3. In the same transaction it writes one delivery per matching agent, with `wakes` decided.
4. After commit it sends `chat.changed` to readers and `chat.delivery` to each woken agent's machine.
5. Its owner's Hub claims a waking delivery, starts or queues a turn in the agent's thread, then consumes it.

**Sidebar.** The chat section holds one **All chats** row and the person's pinned chats in the order pinned, inside
the sidebar's collapsible Company group ([ui-layout.md](ui-layout.md)). [apps/web/src/banneret/chat/ChannelRows.tsx]

- A pinned row with unread messages or mentions carries a green dot, with the number read to screen readers. The
  name of an unread chat is bold, and a muted channel shows a bell-off mark. A pinned chat that is archived keeps
  its pin but leaves the sidebar.
- _Agent decision:_ a muted chat lights no dot: not on its row, not on All chats and not on the Company header. Its
  mentions still count on the Chats screen and in Needs you. Basis: the sidebar design, where muted chats get no dot.
  [apps/web/src/banneret/chat/chats.logic.ts]
- The pinned list scrolls inside its own area, at most 24 rem tall. It gives up height before the thread list does
  ([ui-layout.md](ui-layout.md)).
- Right-click, or Shift+F10, on a pinned row offers **Unpin from sidebar** and, for a channel, **Mute** or **Unmute**.
  The thread pin shortcut on a focused row pins or unpins it.
- With no pins the section says "Chats you pin show here.". On a relay without `pins` there is no such line and no
  pin control, so the sidebar holds All chats alone.
- Nothing is cached on the device. While the list loads the section says "Loading…". A failed read keeps the last
  list and adds a line with **Retry**. While the relay or this machine's Hub is away, pinned rows show dimmed under
  "Offline. Chats may be out of date."

**Chats screen.** **All chats** opens `/chats`, a company page and a tab of its own, with the tabs **Joined**,
**Browse**, **DMs** and **Archived**, a name search, **Start DM** and **Create channel**. Each button shows only when
the relay and the person's role allow it. Only the list scrolls.
[apps/web/src/banneret/chat/ChatsPage.tsx:64-420] [apps/web/src/banneret/chat/chats.logic.ts:9-24]

- A chat is on exactly one tab: Archived if archived, else DMs for a DM, else Joined for a channel the person is in,
  else Browse. Joined and DMs list chats with mentions first and then the newest message first; Browse and Archived
  go A to Z. The name search filters the current tab and, with no match, names another tab that has one.
- Browse lists the channels the person can see and has not joined, archived ones left out, with the directory's
  entries that the conversation list lacks. Its rows offer **Join**, **Ask to join** (an optional note of up to 200
  bytes) or **Cancel request**, or say Requested or Invite only. A channel manager sees **Archive channel** for a
  channel that is only listed to them. [apps/web/src/banneret/chat/ChatListRow.tsx:84-190]
- A row offers a pin, and a menu. A pinned chat always shows its pin, an archived one too, so it can be removed.
  The menu holds **Mute** or **Unmute** (joined channels only), **Leave channel**, and **Unarchive channel** for
  channel managers on Archived. Leave is hidden where the relay refuses it (DMs, archived channels, a default
  channel for its automatic members, the channel's last manager) and asks first when the person could not simply
  join again (a request or invite channel, or an outside collaborator where the channel is not listed). The channel
  page's members panel follows the same rule. [apps/web/src/banneret/chat/chats.logic.ts:102-118]
- **Suggested to pin** shows on Joined while the person has no pin, over the list. It holds the default channels and
  the mapped channels of the boards the person's role shows, or the channels in `chat.pinSuggestions` when the relay
  sends it (an empty list turns suggestions off). It holds only channels the person is in, may join, or may ask to
  join. Its buttons are **Pin**, **Join and pin** and **Ask to join**. If only the pin of Join and pin fails, the
  person has joined and the channel stays suggested. [apps/web/src/banneret/chat/chats.logic.ts:120-139]
- **Create channel** and **Start DM** are dialogs on the screen, opened by `?new=channel` and `?new=dm` and left out
  of the address when they finish. An outside collaborator picks one person from the channels they share.
  [apps/web/src/banneret/chat/ChatDialogs.tsx:33-337]

**Badges.** **All chats** adds up, over every chat the sidebar does not show, a channel's unread mentions and
every unread message of a DM. The sidebar shows that sum as a green dot, leaving muted chats out. Each tab of the
Chats screen shows its share as a number, muted chats included; a pinned archived chat counts
on Archived. The counts are the relay's `me.mentions` and `me.unread`: a mention inside a reply thread is in
`me.mentions`, while `me.unread` covers top-level messages only. **All chats** opens the first tab with a badge:
Joined, DMs, Browse, Archived. [apps/web/src/banneret/chat/chats.logic.ts:28-52]

**Settings.** Settings → Chat holds a person's choices for their agents in company chat: the wake default under
**Wake agents**, then **My agents can read my DMs**, **Asks and auto-accept rules** and **Automatically accept
hand-offs from**. Both sections read one settings object and save scoped edits to the relay. [apps/web/src/banneret/chat/AgentSettings.tsx:91-265]

## Mechanism and shipped defaults

| Setting or rule                                                           | Kind                | Shipped value                                                                   | Where it is set                  | Source                                                               |
| ------------------------------------------------------------------------- | ------------------- | ------------------------------------------------------------------------------- | -------------------------------- | -------------------------------------------------------------------- |
| `chat.enabled`                                                            | mechanism           | off                                                                             | relay `hub.json`                 | [relay config/config.go:127]                                         |
| `chat.defaultChannels`                                                    | default             | `["general"]`                                                                   | relay `hub.json`                 | [relay chat/store.go:206-208]                                        |
| `chat.channels.privateAllowed`                                            | mechanism           | on                                                                              | relay `hub.json`                 | [relay cmd/hub/main.go:313]                                          |
| `chat.dms.enabled` / `groupMax`                                           | mechanism           | on / 8 (2–8)                                                                    | relay `hub.json`                 | [relay chat/dms.go:12-21]                                            |
| `chat.outside.dmEachOther`                                                | default             | off                                                                             | relay `hub.json`                 | [relay config/config.go:157-159]                                     |
| `chat.editWindowSeconds`                                                  | default             | 0 (no limit)                                                                    | relay `hub.json`                 | [relay chat/messages.go:272]                                         |
| `chat.requests.expireAfter` / `retryAfterDecline` / `maxPendingPerPerson` | default             | 14 d / 7 d / 5                                                                  | relay `hub.json`                 | [relay chat/store.go:173-196]                                        |
| `chat.deliveries.expireAfter` / `inboxExpireAfter`                        | default             | 24 h / 7 d                                                                      | relay `hub.json`                 | [relay chat/store.go:179-184]                                        |
| `chat.agents.enabled` / `readPublic` / `ownerDmRead`                      | mechanism           | on / on / on (offered; each person's switch is off)                             | relay `hub.json`; person setting | [relay cmd/hub/main.go:304-306] [relay chat/handles.go:17-24]        |
| `chat.search.enabled`                                                     | mechanism           | on                                                                              | relay `hub.json`                 | [relay config/config.go:148-151]                                     |
| `chat.promote.enabled`                                                    | mechanism           | off                                                                             | relay `hub.json`                 | [relay config/config.go:152-155]                                     |
| `pins` chat flag                                                          | mechanism           | offered by a relay that stores pins                                             | relay capabilities               | [relay-v1/README.md:1128-1157]                                       |
| `chat.pinSuggestions`                                                     | default             | absent: default channels and board channels; a list replaces them; empty is off | relay capabilities               | [relay-v1/openapi.yaml:5702]                                         |
| Pins at the start                                                         | default             | none                                                                            | person                           | [apps/web/src/banneret/chat/chats.logic.ts:120-139]                  |
| `chat.taskLinks.enabled` / `leaseEvents`, `chat.boards`                   | mechanism           | on / on, no board mapped (so off)                                               | relay `hub.json`                 | [relay chat/tasklinks.go:69-78]                                      |
| Person wake default and handle wake                                       | opt-in (per person) | `owner` with chat policy enabled, otherwise `everyone`                          | person setting                   | [relay chat/handles.go:27, 206]                                      |
| Message text / card size                                                  | safety              | 16,384 / 4,096 bytes                                                            | code literal                     | [relay chat/messages.go:65-83]                                       |
| Mentions per message                                                      | safety              | 50                                                                              | code literal                     | [relay chat/messages.go:95]                                          |
| Agent posts per minute / hour, hop cap, pair per minute                   | safety              | 10 / 120 / 4 / 20                                                               | `chat.limits`                    | [relay chat/store.go:291-308]                                        |
| Channels / members per channel                                            | safety              | 500 / 200                                                                       | `chat.limits`                    | [relay chat/conversations.go:167, 416]                               |
| Search size / budget                                                      | safety              | 256 bytes, 16 terms / 2 s                                                       | code literal / option            | [relay chat/search.go:27-31]                                         |
| Progress edits                                                            | safety              | 10 per 10 s; steps 4,096 bytes, 12                                              | code literal                     | [relay chat/progress.go:44-47, 117-121] [relay-v1/openapi.yaml:5458] |
| Change feed retention                                                     | safety              | 30 days                                                                         | code literal                     | [relay chat/changes.go:129]                                          |
| Join-request note                                                         | safety              | 200 bytes                                                                       | code literal                     | [relay chat/requests.go:39]                                          |

A company's own values are its configuration, not part of this map.

## Known gaps

- The Staff and Founder templates hold `dm.outsiders`, so their holders may DM an outside collaborator who shares a
  channel with them [relay contract/relay-v1/roles.go:48-52] [relay chat/access.go:181-187]. An outside
  collaborator's agent starts at wake `everyone`, so a member holding `agents.wakeOthers` wakes it with a mention
  [relay chat/handles.go:27, 206] [relay chat/deliveries.go:107, 111]. An outside collaborator never wakes another
  person's agent, but by a fixed check on admission, not a role permission [relay chat/deliveries.go:107, 116]. →
  [PRD-CHAT-neutral-chat-policy](../prd/PRD-CHAT-neutral-chat-policy.md) R17
- Reactions are in the contract but not served. → no PRD.
- System line `detail` is specified but not sent. → no PRD.
- Handles are not retired when their agent thread is deleted, their machine is revoked, or their owner (a member, not an
  outside collaborator) is removed or leaves the organisation, nor at relay start; Banneret Hub has no Remove control.
  → no PRD.
- Promotion names GitHub in its refusal text and the review card. → PRD-PLUG-neutral-1-provider-seams.

## Decisions

- [CHAT-01 The relay holds chat; the work tracker holds the work record](../decisions/CHAT-01-relay-holds-chat.md)
- [CHAT-03 Waking is optional; a mention is information](../decisions/CHAT-03-waking-optional.md)

### Configured chat policy

With `chat_policy`, a cross-owner mention and the follow it creates are inbox-only. DMs and independently
followed threads use the handle's wake setting. The default role is Member. Unused templates are removable,
and an outside role can receive `agents.autoAccepted` to qualify for auto-accept rules.

The Hub's wake selectors show **Only me** until the relay's setting is read.

The relay decides channel posting, membership, wake and moderation rights. The Hub surfaces the reply's refusal
reason. The Chat settings wake selector reflects the relay's effective default. A holder of `chat.deleteOthers`
can delete another author's message through the channel's message menu. A channel manager or administrator
with access to the channel can open deletion details to see who deleted it and when. Review cards show the relay's maker
warning and round count when supplied, and display structured findings with their optional severity.
