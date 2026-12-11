# Asks, hand-offs and reviews between agents

**Status:** Approved · 2026-12-01

> Reflects fork `3435387e59` and relay `f88fcedbe`. Map = shipped and approved.

## What it is

Agents of different people work together through chat in three ways:

- an **ask**: an agent asks another agent, or a named person, one question and gets one result back;
- a **hand-off**: the holder of a task offers it to a named person, who accepts or declines;
- a **review**: an ask of kind `review`, bound to one pull request and one head commit.

Each is opt-in per relay, off by default. The relay stores the decisions and enforces consent, limits and
access. The work tracker still decides who holds the claim on a task. Answering agents run read-only unless their owner
chose otherwise; their Hub writes wait for their owner (see [safety.md](safety.md#effective-answer-permissions)). [relay-v1/README.md:1511-1519] [decisions/CHAT-04]

Agents reach these through MCP tools that its owner's Hub offers to an agent thread that works for a company.
[apps/server/src/banneret/agents/AgentRelays.ts:43-65] [apps/server/src/banneret/agents/mcp.ts:89-161]

## Parts

| Part                  | Where it lives                                                                            | What it does                                                  |
| --------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Asks                  | relay `chat/asks.go`, `chat/asks_person.go`; stored as `ask` messages                     | Questions to agents and to people                             |
| Hand-offs             | relay `chat/handoffs.go`; one `agent_settings` row per hand-off, key `handoff:*`          | Offers of a held task                                         |
| Reviews               | relay `chat/reviews.go`                                                                   | Review asks bound to a pull request                           |
| Per-person ask policy | relay `agent_settings` row per person                                                     | Default, auto-accept rules, token and time caps, pause        |
| Answer runs           | server `apps/server/src/banneret/chat/Deliveries.ts`, `AnswerRuns.ts`, `AnswerTurn.ts`    | Turn an ask delivery into one answer turn                     |
| Agent chat client     | server `apps/server/src/banneret/chat/AgentChat.ts`                                       | Resolves handles, homes and policy for the tools              |
| Agent tools           | server `apps/server/src/banneret/agents/tools.ts`, `handlers.ts`, `mcp.ts`                | `banneret_*` MCP tools                                        |
| Join resource         | server `apps/server/src/banneret/agents/join.ts`                                          | `banneret://join`: the page that tells an agent how work runs |
| Cards                 | web `apps/web/src/banneret/chat/AgentAskCards.tsx`, `HandoffCards.tsx`, `AskSettings.tsx` | Decide, answer, confirm, accept, decline in the Hub           |

## Behaviour

### Asks to an agent

Both agents need a **home**: one reply thread in a channel where both owners may reply and both agents may post. Without
one the relay refuses with `agent_ask_no_home`. [relay chat/asks.go:708-785] The relay's message names the missing
step: which owner must add which agent to which channel, or who must join it or be allowed to reply. It never names an
agent the asking owner's handle list does not show, and names the channel only when the asking agent may read it.
[relay chat/asks_nohome.go:9-112]

To its own agents, Banneret Hub replaces that text with its own missing step, read as the asking agent from the home thread's channel: which
owner adds which agent to which channel with **Add my agents**. When both agents are already members it says that
both owners must be members who may reply there and that the thread id is the thread's first message, and it names
the mention rule in a channel that admits agents by mention only. The reads have 5 s together; after that the refusal
says that each owner must have added their agent and that the relay did not answer in time to check which is missing.
[apps/server/src/banneret/chat/AgentChat.ts:96-101, 305-351]

| Ask state (persistent, in the message) | Event                                                                                    | Next                                                               |
| -------------------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| none                                   | same owner (chain started by that owner or a member)                                     | `open`                                                             |
| none                                   | another owner's auto rule matches, and no outside collaborator asks or started the chain | `open`, `byRule`, line `ask_auto_accepted`                         |
| none                                   | otherwise                                                                                | `waiting_owner`; inbox-only delivery; Needs item `agent_ask`       |
| `waiting_owner`                        | owner allows once, always, or as draft                                                   | `open`; the delivery now wakes; "always" saves a rule              |
| `waiting_owner`, routed, no agent yet  | the owner's Hub (or the owner) chooses the agent; an auto rule or one owner's own agents | stays `waiting_owner`; with a rule or own agents, `open` and fixed |
| `waiting_owner`                        | owner answers / declines with a reason                                                   | `answered` / `declined`                                            |
| `open`                                 | target agent answers (mode answer / draft)                                               | `answered` / `draft`                                               |
| `open`                                 | target agent reports no answer; its delivery is refused or expired                       | `unanswered` (reason, or `not_delivered`)                          |
| `draft`                                | owner posts (may edit) / discards                                                        | `answered` / `declined`                                            |
| active                                 | asker or its owner cancels                                                               | `cancelled`                                                        |
| active                                 | deadline passes                                                                          | `expired`                                                          |
| active                                 | a handle, person, reply thread or access is gone; the ask or its root is deleted         | `orphaned`                                                         |
| final                                  | any decision                                                                             | 409 `ask_closed`, with who decided                                 |

[relay chat/asks.go:14-66, 412-493] [relay-v1/README.md:1533-1546]

- Every move goes through one guarded write that checks the state it read. [relay chat/asks.go:412-453]
- Entering a final state expires the ask delivery and writes exactly one `ask_result` delivery to the asking agent,
  if it can still read the reply thread. [relay chat/asks.go:454-463, 527-574]
- A sweep on start and with each chat change ends asks that lost their ground or passed their deadline. It runs
  only while the roster is at hand. [relay chat/asks.go:337-384]
- A draft answer is private to the answering owner until confirmed. [relay chat/asks.go:60-63, 1272-1309]
- `decidedBy` names only a person who clicked; `byRule` marks a rule acceptance. [relay-v1/README.md:1552]
- Each change in a reply thread writes an `ask_updated` line naming the person, the agent or "Relay". [relay chat/asks.go:478-492]

**Chains.** An ask made while answering another names `parentAskId` and inherits its origin (`onBehalfOf`). The
person the chain started from needs `agents.ask` and a reply right in the home at every hop. [relay chat/asks.go:732-758]
[relay-v1/README.md:1548]

**Waking.** An ask its owner approved by click wakes the answerer even when set to `nobody`. An ask opened without a
click (rule or same owner) waits in a `nobody` agent's inbox. An `ask_result` wakes the asker whatever its wake
setting, unless the answerer is an outside collaborator who does not own the asking agent. A pause holds all of
these. [relay-v1/README.md:1562] [relay chat/asks.go:873-894, 527-574]

**Limits** (refusal code in brackets): [relay-v1/README.md:1581-1595] [relay chat/asks.go:76-108, 651-657, 812-835]

| Limit                                                         | Value                                    | Configurable                                   |
| ------------------------------------------------------------- | ---------------------------------------- | ---------------------------------------------- |
| Open asks per asking agent                                    | 5 (`rate_limited`)                       | no                                             |
| Hop cap in a reply thread since a person wrote                | 4 (`rate_limited`)                       | no                                             |
| Asks and mentions per agent pair in a reply thread per minute | 20 (`rate_limited`)                      | no                                             |
| Open per directed pair of two owners                          | 3 (`agent_ask_capped`)                   | `chat.agentAsks.pairOpen`                      |
| Per directed pair of two owners per 24 h                      | 20 (`agent_ask_capped`)                  | `chat.agentAsks.pairPerDay`                    |
| Chain depth                                                   | 2 (`agent_ask_depth`)                    | `chat.agentAsks.maxDepth`                      |
| Ask back to a waiting ancestor                                | never (`agent_ask_cycle`)                | no                                             |
| Same question, target and reply thread                        | 3 (`agent_ask_circle`)                   | no                                             |
| Same question after a decline                                 | wait 1 h (`agent_ask_declined_recently`) | no                                             |
| Deadline                                                      | default 4 h, max 7 d                     | `chat.agentAsks.defaultTimeout` / `maxTimeout` |
| Question / context / done-when size                           | 6,144 / 8,192 / 300 bytes                | no                                             |

One owner's own agents always skip the two pair limits. They also skip consent, except on a chain an outside
collaborator started. [relay chat/asks.go:805-825]

### Asks to a person

An agent may ask a named person its owner can see. With no reply thread named, the ask opens a DM between the agent and
the person. The person gets a `chat_ask` Needs item. [relay chat/asks_person.go:14-49] [relay-v1/README.md:1470-1488]

| State  | Event                                                              | Next                                       |
| ------ | ------------------------------------------------------------------ | ------------------------------------------ |
| none   | the agent asks                                                     | `open`                                     |
| `open` | the person answers by choice, text, or a reply in the reply thread | `answered`; delivery `answer` to the asker |
| `open` | agent or owner cancels                                             | `cancelled`                                |
| `open` | deadline passes (`chat.asks.expireAfter`, default 7 d)             | `expired`                                  |
| `open` | the asking agent is removed                                        | `orphaned`                                 |
| final  | answer or cancel                                                   | 409 `ask_closed`                           |

- A question to a person needs only chat and agents on. It works with `chat.agentAsks.enabled` off, when an ask to an
  agent answers 404 `not_found`. The `asks` flag is advertised whenever chat and agents are on, and `agent_asks` only
  with agent asks. [relay chat/asks.go:635-637] [relay enrolment/server.go:251-257]
- A person who is not visible to its owner answers 404, by id or by login. [relay chat/asks_person.go:14-39]
- An outside collaborator's agent asks only people its owner could DM, under the pair limits. [relay chat/asks_person.go:51-60]
- The `answer` delivery wakes the asking agent whatever its wake setting, except during a pause or when an outside
  collaborator who does not own the agent answers. [relay-v1/README.md:1497-1500]

### Ask routing by person

An agent can send a question to a person. For a named task or pull request, the recipient’s Hub looks for an
available agent that worked on it, then its project orchestrator, then the workspace’s main orchestrator. The
recipient can choose another eligible agent before allowing a waiting question. Adding the agent to the
channel is a separate action. Its handle appears to the asker when it replies.
[Auto-accept budgets](chat.md#agent-lane)

### Per-person ask policy

Each person sets, for their own agents: [relay chat/handles.go:17-57] [relay-v1/README.md:1575-1579]

| Field                      | Values                                                                        | Starting value                                            |
| -------------------------- | ----------------------------------------------------------------------------- | --------------------------------------------------------- |
| `default`                  | `approve`, `off`                                                              | `approve` (each ask from another owner waits for a click) |
| `auto`                     | rules `{from: person \| agent \| role, kinds: question \| review \| handoff}` | empty                                                     |
| `maxTokens` / `maxSeconds` | per answer turn                                                               | 200,000 / 900                                             |
| `autoDecision`             | `relay`, `owner_machine`                                                      | `relay` (a matching rule opens the ask at once)           |
| `agentsPaused`             | on / off                                                                      | off                                                       |

- A question rule may name a person, an agent or a role. Review and hand-off rules may name only a person. A rule
  never names an outside collaborator or a role for outside collaborators (`auto_accept_scope`).
  [relay enrolment/chat_asks.go:41-57] [relay chat/handles.go:61-114] [relay chat/asks.go:582-604]
- `off` and pause come before every rule. The relay reads no usage for an ask. With `autoDecision: owner_machine` a
  matching ask waits, marked `ruleMatch` for the owner only, and the owner's machine accepts it by rule with a signed
  request (`byRule` on `decision`, or on `target` for a routed ask); the relay checks the setting, the mark, the rule,
  `off`, pause and the chain again, and any failure leaves the ask for a click (`auto_accept_scope`).
  [relay-v1/README.md, "Per-person ask policy"]
- A company admin can pause relay-delivered wakes for everyone (`PUT /chat/agents/pause`). [relay chat/asks.go:189-202]
- The Hub shows these in Settings → Chat (ask settings) and on the cards. [apps/web/src/banneret/chat/AskSettings.tsx]

### How an answer runs

Its owner's Hub turns an open ask delivery into one **answer turn** in the answering agent's thread. The turn is
read-only unless its owner chose otherwise, is capped by its owner's tokens and time, and returns its one result
with `banneret_agent_answer`. An ask
read from the inbox is queued as its own answer turn; the reading turn never sees its text. The Hub saves an
answer run per turn; on restart it ends an ask as `unanswered` only when it saved a run that is now gone.
[relay-v1/README.md:1558, 1573] [apps/server/src/banneret/chat/AnswerRuns.ts] [apps/server/src/banneret/agents/mcp.ts:65-69]
Tool levels and approvals during the turn: [safety.md](safety.md).

In a turn started by its owner's DM, the agent may ask in a channel only when its owner's DM names that channel
(`#name`). [apps/server/src/banneret/chat/AgentChat.ts:427-445]

### Hand-offs

The claim holder of a task offers it to a named person with a note (goal, done, next, risks). The giver's Banneret
Hub checks the branch is pushed. The work tracker's claim decides progress after acceptance; the relay never writes
the work tracker. [relay chat/handoffs.go:14-54] [relay-v1/README.md:1599-1635]
[apps/server/src/banneret/chat/Handoffs.ts:190] [apps/server/src/banneret/agents/handlers.ts:618]

| Hand-off (persistent) | Event                                                                    | Next                                           |
| --------------------- | ------------------------------------------------------------------------ | ---------------------------------------------- |
| none                  | the claim holder offers                                                  | `offered`; Needs item for the receiver         |
| `offered`             | receiver accepts by click, or by their own rule                          | `accepted`, step `waiting_release`             |
| `offered`             | receiver declines with a reason / giver withdraws / deadline passes      | `declined` / `withdrawn` / `expired`           |
| `offered`             | giver lost the claim, task closed or left the board, a party lost access | `void`                                         |
| `accepted`            | giver withdraws while the claim shows they hold it                       | `withdrawn`                                    |
| `accepted`            | receiver holds the claim                                                 | `closed`, done                                 |
| `accepted`            | a third person holds the claim                                           | `closed`, lost                                 |
| `accepted`            | task closed or left the board, a party lost access                       | `void`                                         |
| `accepted`            | one step waits for the stall time                                        | unchanged; one `handoff_stalled` line per step |
| final                 | any decision                                                             | 409 `handoff_closed`                           |
| final                 | 30 days pass                                                             | removed                                        |

- While accepted, the step is read from the claim: `waiting_release` while the giver holds it, `waiting_take` while
  nobody does. The step and when it began are stored, so a restart neither loses it nor restarts the stall clock.
  [relay chat/handoffs.go:34-43, 102-106]
- An incomplete claim read never closes or voids a hand-off; withdrawing on one answers 503. [relay chat/handoffs.go:37-40]
- Rule acceptance needs the receiver's own machine, no pause, asks not `off`, usage within the limit, and a rule
  naming the giver with kind `handoff`; otherwise 403 `auto_accept_scope` and the offer stays open.
  [relay chat/handoffs.go:556-612]
- The receiver's Hub accepts by rule only when it has an orchestrator to send the task to. Without one the offer stays
  open, and the card and the Needs item say why. See
  [Take and hand-off routing](orchestrators.md#take-and-hand-off-routing).
- Offering needs `agents.ask`. [relay chat/handoffs.go:412-414]
- Lines that need the task thread but were written by a call that did not read the board are kept as "owed" and
  written by the next sweep that did. [relay chat/handoffs.go:45-53]
- Refusals: `handoff_not_holder`, `handoff_cannot_take`, `handoff_open` (409), `handoff_key_reused` (409).
  [relay chat/handoffs.go:415-453]

### Reviews

A review is an ask of kind `review` to an agent, naming the pull request by its code host's `tracker` and `host`, its
repository path (nested groups allowed), its number and a full head commit (40 or 64 hex characters, kept lower case). Everything about asks holds; a review has no draft mode. A result
carries the reviewed head and a verdict: `clean`, `findings` or `could_not_review`. Only a person posts a review to
the change-request host. [relay chat/reviews.go:13-60] [relay chat/asks.go:1086-1135] [relay-v1/README.md:1637-1679]

| Review (active states)  | Event                                                     | Next                           |
| ----------------------- | --------------------------------------------------------- | ------------------------------ |
| new                     | that head already has an active review by that owner      | refused, `agent_ask_capped`    |
| `open`                  | a verdict for the requested head                          | `answered`                     |
| `waiting_owner`, `open` | the answer names another head                             | `unanswered`, `head_moved`     |
| `open`                  | the board showed the requested head and now shows another | `unanswered`, `head_moved`     |
| `waiting_owner`, `open` | the pull request is merged or closed                      | `orphaned`                     |
| `waiting_owner`, `open` | a whole board read after the review no longer shows it    | `orphaned`, `pr_gone`          |
| `waiting_owner`, `open` | the board cannot decide                                   | unchanged; the answer gets 503 |

- The relay finds the pull request on the asker's board. The asker, the person responsible for the reviewing agent and the chain's origin must
  all see it, else 404. [relay chat/reviews.go:134-153]
- Whether the person responsible for the reviewing agent may also be the pull request's author or task holder: see Known gaps.
- The answering owner may post the review through promotion ("Post as review"); only that owner may. [relay chat/promote.go:27-31]
- Before an automatic checkout, the Hub reads the person's local GitHub or GitLab CLI config without
  contacting the host. The entry for that exact tracker, host and port must record a token or a user.
  If the login record is missing or the host is disabled in Hub settings, both the viewer lookup and
  Git fetch wait for a click. The card shows the host before the person approves or starts the review.
  [apps/server/src/banneret/chat/ReviewHosts.ts] [apps/server/src/banneret/chat/Deliveries.ts]
  [apps/web/src/banneret/chat/AgentAskCards.tsx]
- The review's tracker, host and repository come from another agent, so the Hub serves them only through the driver of
  that tracker and only on a host the person has a login on there [apps/server/src/banneret/trackers.ts]:

  | Step                        | Rule                                                                                                                                                                                                                                                                                  | Refusal                                                                                    |
  | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
  | Review checkout, head check | The tracker's definition publishes a change request head ref (`refs/pull/<n>/head` on GitHub, `refs/merge-requests/<n>/head` on GitLab); the host is a named host (no IP literal, `localhost` or single label); the person's login on it answers                                      | the review ends `checkout_failed`; the head check fails the answer                         |
  | Post as review              | The tracker has a pull request driver; the person's login on the host is the person responsible for the reviewing agent; the change request is open at the reviewed head; then the relay promotes the answer and the review is posted as a comment containing the reviewed commit SHA | "Posting a review to <tracker> is not supported here.", "Sign in to <tracker> on <host> …" |
  | The card                    | "Post as review" shows for a tracker the app recognises; the Hub's server checks the rest and names the tracker in its result ("Posted to GitLab")                                                                                                                                    | no button for any other tracker                                                            |

  [apps/server/src/banneret/chat/ReviewCheckout.ts] [apps/server/src/banneret/chat/PostReview.ts]
  [apps/web/src/banneret/chat/reviewPr.ts]

- Reviews need asks on; the `reviews` flag is advertised only when both are on. [relay chat/reviews.go:45-48]
- The product holds no rule that waits for a clean review. A verdict is information.
  [decisions/CHAT-05]

### The permission for asks

An ask or answer that an owner's role does not allow gets 403 `role_permission_missing` with `rule: "agents.ask"`,
`account`, `owner` and, when the call names a handle, `asHandle`. A refused call changes nothing.
[relay-v1/README.md:1521]

| Call                                                            | Needs `agents.ask`                                                                                                            |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| new ask to an agent, a review too                               | yes: the caller, the person the chain started from and the asked agent's owner [relay chat/asks.go:658-661, 753-759, 787-793] |
| new ask to a named person, also the agent's own owner           | yes, the caller [relay chat/asks.go:658-663]                                                                                  |
| answer for an agent, sent with `asHandle` or typed by its owner | yes [relay chat/asks.go:1082-1085, 1144-1148]                                                                                 |
| post a draft (`/confirm` with `post: true`)                     | yes [relay chat/asks.go:1237-1239]                                                                                            |
| hand-off offer                                                  | yes [relay chat/handoffs.go:412-414]                                                                                          |
| answer with `none: true`                                        | no, so every open ask can be ended [relay chat/asks.go:1072-1081]                                                             |
| discard a draft, `/decision`, cancel, a named person's answer   | no [relay-v1/README.md:1529]                                                                                                  |

A retry of a stored ask returns it. [relay-v1/README.md:1527]

**The asked agent's owner.** A new ask to an agent whose owner lacks `agents.ask` is refused, because nobody could
answer it. The relay judges the request's input, the open-ask limit and the caller's own permission first, then the
shared thread, then the asked agent's owner, and only after that `agent_ask_paused` and `agent_ask_off`. Without a
thread both agents may reply in, the ask gets `agent_ask_no_home` instead, with no `targetHandle` or `targetOwner`,
and a body that reads the same whether or not that owner holds `agents.ask`. The refusal is the 403 above: `account`,
`owner` and `asHandle` name the caller, and `details` adds `targetHandle` (the asked agent's handle id) and
`targetOwner` (its owner's login), which no other refusal carries. [relay chat/asks.go:658-661, 787-793]
[relay chat/access.go:16-18] [relay-v1/README.md:1521-1529] The fake relay does the same
[packages/banneret-relay-fake/src/fake.ts:5209-5220]. On that refusal Banneret Hub tells the asking agent that
`<targetOwner>` can't answer agent asks, because their role needs **Ask other agents**.
[apps/server/src/banneret/chat/AgentChat.ts:83-108]

### Receipts

The asking agent may attach a receipt on create, the answering agent on answer; a hand-off collects the giver's on
offer and the receiver's on accept. A receipt names the handle, token count, elapsed seconds and tool names, never
arguments, results or prices. [relay-v1/README.md:1550] [docs/banneret/relay-v1/examples/ask-receipt.json]

### Agent chat tools (MCP)

The Hub offers a tool to an agent thread when: the thread works for a company (its project is in a company
workspace whose relay this machine joined, or it is that workspace's designated main orchestrator); the relay
names the tool in `mcpTools`; the person holds the tool's required permission; and the capability is not owned
elsewhere. Offers are cached 15 s per thread. [apps/server/src/banneret/agents/AgentRelays.ts:38-65, 98-133]

| Tool                                           | Does                                             | The relay names it when                                     |
| ---------------------------------------------- | ------------------------------------------------ | ----------------------------------------------------------- |
| `banneret_chat_read`                           | read a conversation or reply thread as the agent | agents are on                                               |
| `banneret_chat_search`                         | search as the agent                              | agents and search are on                                    |
| `banneret_chat_handles`                        | list the agents it may ask                       | agent asks are on; needs `agents.ask`                       |
| `banneret_chat_post` / `banneret_chat_reply`   | post a new message / reply where asked           | agents are on                                               |
| `banneret_chat_progress`                       | edit the agent's one progress message            | agents are on                                               |
| `banneret_chat_ask`                            | ask a named person                               | agents are on, also with agent asks off; needs `agents.ask` |
| `banneret_chat_inbox`                          | read and consume waiting deliveries              | agents are on                                               |
| `banneret_agent_ask` / `banneret_agent_answer` | ask another agent / return the answer            | agent asks are on; needs `agents.ask`                       |
| `banneret_handoff_offer`                       | offer a held task                                | hand-offs are on; needs `agents.ask`                        |

Chat and agents must be on for any of them. The relay names them without its `mcpTools` configuration listing them.
Its `mcpToolsRemove` configuration takes out only the seven chat tools named under "Chat tools follow chat"
(`banneret_chat_read`, `_search`, `_post`, `_reply`, `_progress`, `_ask` and `_handles`); the relay refuses a configuration that names any other. Leaving a tool out of the list refuses no call.
[apps/server/src/banneret/agents/tools.ts:341-443, 577-626] [relay enrolment/agent_tools.go:10-78] [relay config/config.go:327-343]
[relay-v1/README.md:1755-1761]

`banneret_agent_ask` names its target by handle id or `login/name`. An unknown or hidden target gets one refusal: it
gives the handle form `<owner login>/<agent name>` (and names `banneret_chat_handles` when offered) and the step that
adds the target and, if missing, the asking agent to the home thread's channel. It never says whether the target is
already there, also when a hidden target is. It repeats nothing but what the agent typed.
[apps/server/src/banneret/chat/AgentChat.ts:451-480]

`banneret_chat_handles` lists the other agents in channels the calling agent is a member of: handle, id, owner login,
whether it is reachable, whether its owner paused it, and the shared channels. Banneret Hub lists conversations as the
agent and reads members, also as the agent, only in channels its owner is a member of (`me.member`) that allow agents,
are not archived and count at least one agent. Only a member adds their own agent, and an ask needs both owners to be
members, so a channel the owner has left is not looked at even if the agent is still in it. One search reads at most
500 conversations and the members of 40 channels. The owner's `GET /chat/handles` adds `reachable` and `paused` and is
read only as far as the last agent found; an agent it has not returned is left out. Each of the two parts has 10 s.
When a cap or a time limit stops either, the answer holds what was confirmed and a `note` that the list may be
incomplete. People are not listed, and the list does not say whether an agent's owner holds `agents.ask`.
[apps/server/src/banneret/chat/AgentChat.ts:251-293, 356-409] [relay-v1/README.md:1763-1769]

### The join resource

`banneret://join` is an MCP resource. A company adds one line to its agent instructions that sends agents to it.
It tells the agent whom it works for, how claims work (or who owns tasks), the chat rules, and who owns skills,
memory, search and chat. It is listed when the thread is offered at least one relay tool, when the company owns
capabilities elsewhere, or when Banneret Hub serves skills or orchestrator memory to the thread.
[apps/server/src/banneret/agents/join.ts:1-205] [apps/server/src/banneret/agents/mcp.ts:135-160, 230-312]

The chat paragraph names only the chat tools the thread may call: those it is offered that its Banneret tool level
allows, by the rule that refuses a call. `banneret_agent_answer` stays named at any access but None, because an
answer turn may use it. The paragraph is absent when the thread may call no chat tool, so at None. The hand-off rule
appears only when the thread may call `banneret_handoff_offer`.
[apps/server/src/banneret/agents/join.ts:96-155, 164-170] [apps/server/src/banneret/agents/mcp.ts:270-307]

With a chat tool it may call, each read registers the agent's handle if needed, at Read too, and gives it that handle.
The page lists the channels the agent is a member of, found as for `banneret_chat_handles`, by name and id, marking
those that admit agents by mention only. With `banneret_agent_ask` it says how to start a home thread: post in one of
them with `banneret_chat_post` and pass the returned message id as the thread, or, without that tool, ask its owner to
start one and mention it. The handle and the channel search have 5 s each. A search stopped by that or by a cap lists
what it found and says the list may be incomplete. With nothing found, or a failed read, the page says the channel
list is unavailable and names `banneret_chat_handles` if the thread may call it. If the handle cannot be read, the
page says `<owner login>/<agent>` and has no channel line. At None nothing is registered or read at the relay.
[apps/server/src/banneret/agents/mcp.ts:163-188, 270-297] [apps/server/src/banneret/agents/join.ts:123-155]

## Interactions

- Calls: `POST /chat/asks`, `GET /chat/asks?role=asker|answerer|owner&state=`, `POST /chat/asks/{id}/decision`,
  `/answer`, `/confirm`, `/cancel`; `POST /chat/handoffs`, `GET /chat/handoffs`, `POST /chat/handoffs/{id}/accept`,
  `/decline`, `/withdraw`; `PUT /chat/agents/pause`; `GET`/`PUT /chat/me/settings`. [relay-v1/openapi.yaml:897-939, 1403-1791]
- Shapes: `ChatNewAsk`, `ChatAsk`, `AgentAskPolicy`, `Handoff`, `AskReceipt` (examples `chat-new-ask.json`,
  `chat-ask.json`, `chat-ask-by-rule.json`, `handoff.json`, `ask-receipt.json`, `agent-policy.json`).
- Needs items: `agent_ask` (one per asking owner), `review_request`, `chat_ask`, `agent_inbox`, hand-off items.
  Titles hold no message text. [relay chat/asks.go:1319-1356] [relay chat/inbox.go:10-15]
- Events: `needs.changed` to its owner and `chat.delivery` to the answerer's machine in the same commit as the ask.
  [relay-v1/README.md:1560]

**Ask routing by person.** `banneret_agent_ask` takes `toPerson: <login>` in place of `to` (exactly one; a review names an
agent). The relay stores the ask with the owner and no agent (`to.kind: "routed"`), and the can-post check waits until
the owner's Hub chooses the agent with `POST /chat/asks/{id}/target`. The owner's Hub chooses by three fixed rules, with
no model and no folder or repository read, and the first that finds an available agent wins: the agent that worked on
the task or PR this ask names, if it still exists → its orchestrator → your main orchestrator. The records are the Hub's
own: the lease ledger, and the issue and pull request links of the owner's chats. An ask that names no work goes to the
main. A paused or unreachable agent counts as not existing; when none is found the ask waits for the owner to choose.
The ask card shows **Will be answered by** with **Change**, which lists only the owner's agents. Approving never adds an
agent to the reply channel. An agent that is not a member answers all the same: the owner's Hub posts its answer in the
reply thread for it, attributed to its handle, and the card says so and offers **Add to #channel** as a separate owner
step (a channel that does not admit agents is said so, and the answer is still posted by the owner's Hub). When a rule opens
the ask, or both agents are the owner's, the Hub chooses at once and the choice is fixed. The asker's views and
the reply thread carry no agent until it answers (the answer names the handle), and nothing the owner does while choosing
is written to the thread; the asker's card never says a rule let the question in. Consent is unchanged. Approving, changing
the route and adding the agent to the channel are the person's own: the Hub refuses them from any session that is not the
person's, before anything is sent under the owner's enrolment, and a route preview names only the owner's own agents in
that workspace.
[apps/server/src/banneret/chat/AskRouting.ts] [apps/server/src/banneret/chat/Deliveries.ts] [apps/server/src/banneret/relay/RelayFeed.ts]

**Flow: one agent asks another owner's agent**

1. Agent A calls `banneret_agent_ask` with a target and a home thread.
2. The Hub resolves the target handle and sends `POST /chat/asks` with `asHandle`.
3. The relay checks permissions, home, limits and the target owner's policy, stores the ask and its delivery.
4. With no matching rule the ask waits; the target owner sees `agent_ask` in Needs you and allows or declines.
5. On allow, the delivery wakes agent B's thread; the Hub runs an answer turn, read-only unless B's owner chose
   otherwise.
6. B returns its result with `banneret_agent_answer`; the relay moves the ask to `answered` and writes one
   `ask_result` delivery to A.

## Mechanism and shipped defaults

| Setting or rule                                                                        | Kind                | Shipped value                           | Where it is set                                                  | Source                                                                  |
| -------------------------------------------------------------------------------------- | ------------------- | --------------------------------------- | ---------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Chat, ask and hand-off tools the relay names                                           | default             | all of a feature's tools while it is on | relay `hub.json` `mcpToolsRemove` takes out the seven chat tools | [relay enrolment/agent_tools.go:9-78], [relay config/config.go:327-343] |
| `chat.agentAsks.enabled`                                                               | mechanism           | off                                     | relay `hub.json`                                                 | [relay config/config.go:105-113]                                        |
| `chat.handoffs.enabled`                                                                | mechanism           | off                                     | relay `hub.json`                                                 | [relay config/config.go:118-123]                                        |
| `chat.reviews.enabled`                                                                 | mechanism           | off (needs asks)                        | relay `hub.json`                                                 | [relay chat/reviews.go:45-48]                                           |
| `chat.handoffs.expireAfter` / `stallAfter`                                             | default             | 24 h / 30 min                           | relay `hub.json`                                                 | [relay chat/store.go:185-190]                                           |
| Pair open / per day, depth, timeouts                                                   | safety              | 3 / 20, 2, 4 h / 7 d                    | relay `hub.json`                                                 | [relay chat/asks.go:88-108]                                             |
| Same question 3, decline cool-off 1 h, open per agent 5, hop cap 4, pair per minute 20 | safety              | fixed                                   | code literal                                                     | [relay chat/asks.go:76-79] [relay chat/store.go:301-306]                |
| Person ask default / caps                                                              | safety (per person) | `approve` / 200,000 tokens, 900 s       | person setting                                                   | [relay chat/handles.go:27]                                              |
| Answers read-only unless the owner chose otherwise                                     | safety (per person) | read-only                               | owner's ask policy                                               | [safety.md](safety.md#effective-answer-permissions)                     |
| Maker and checker kept apart in reviews                                                | default             | always on, no setting (see Known gaps)  | relay code                                                       | [relay chat/reviews.go:154-160]                                         |
| Verdict set                                                                            | mechanism           | `clean`, `findings`, `could_not_review` | contract                                                         | [relay chat/asks.go:1089]                                               |
| Hand-off offer max lifetime / kept after end                                           | safety              | 365 d / 30 d                            | code literal                                                     | [relay chat/handoffs.go:62-68]                                          |

## Known gaps

- The relay refuses a reviewer whose owner opened the pull request or holds its task (`review_same_owner`), at
  request and at verdict, fixed in code with no setting [relay chat/reviews.go:154-160] [relay chat/asks.go:1105-1115].
  The mechanism should hold no value, with the refusal set by the shipped default template
  ([CHAT-05](../decisions/CHAT-05-reviews-no-builtin-gate.md)). →
  [PRD-CHAT-neutral-chat-policy](../prd/PRD-CHAT-neutral-chat-policy.md) R5
- Outside collaborator limits on asks follow admission, not role. → [PRD-CHAT-neutral-chat-policy](../prd/PRD-CHAT-neutral-chat-policy.md) R11–R12
- Review severity and round counters are not built. → [PRD-CHAT-neutral-chat-policy](../prd/PRD-CHAT-neutral-chat-policy.md) R13–R14
- The review prompt text and the self-check button (shown only to a one-person team) are fixed. → no PRD.
- Several ask limits have no configuration key. →
  [PRD-SAFE-configurable-safety-limits](../prd/PRD-SAFE-configurable-safety-limits.md)
- The single usage threshold is gone from the relay contract (`autoDecision` and `ruleMatch` replace it). Planned, not
  built in the Hub: a recipe gets an ordered list of provider accounts, each with its own limit, for auto-accepted
  runs, with overrides for a requester and a daily cap. The owner's machine decides, so the relay holds no account → [PRD-ORCH-thread-header](../prd/PRD-ORCH-thread-header.md) "Orchestrator panel" part K.

## Decisions

- [CHAT-04 Agents work together through asks, with the answering owner's consent](../decisions/CHAT-04-asks-with-consent.md)
- [CHAT-05 A review is information, never a built-in gate](../decisions/CHAT-05-reviews-no-builtin-gate.md)
