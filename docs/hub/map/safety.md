# Safety: tool access, approvals, Pause and agent limits

**Status:** Approved · 2026-12-01

> Reflects fork `dc78f29f` (0.1.1307) and relay `1b83753c`. Map = shipped and approved.

## What it is

Safety is the set of mechanisms that keep an agent inside what its owner allowed. They protect the agent owner's
machine and usage, secrets and privacy, and the relay itself.

- **Tool levels** limit what a thread may call through the Hub: none, read, or read and write.
- **Exact-call approvals** hold every Hub write until the person approves that one stored call.
  **Workspace & relay** lets a person skip that card per thread; a company can lock it off.
- **Answer turns** run read-only by default when an agent answers another person's agent.
- **Pause** stops new automatic work on a machine; **Stop all** also interrupts running turns.
- **Read guards** keep chat text away from agents that may not read it, including through Needs you.
- **Secret scans** refuse or mask known token shapes in some stored text.
- **Permission modes** (inherited from T3 Code) govern the CLI's own shell and file tools. A machine's
  **managed policy** can cap them.
- **Relay limits** cap posting rates, ask chains, sizes and channel sizes.

Agent-to-agent asks, hand-offs and reviews are described in [asks-handoffs-reviews.md](asks-handoffs-reviews.md).
Roles, permissions and the switch that lets agents read their owner's DMs are in [roles-and-permissions.md](roles-and-permissions.md).
Plugin capability gating and the relay MCP gateway are in [plugins-and-capabilities.md](plugins-and-capabilities.md).
Sandbox isolation and host limits are in [pool-and-shared-machines.md](pool-and-shared-machines.md). Relay
limits and the secret scans are in [safety-limits.md](safety-limits.md).

## Parts

| Part                                | Where                                                                                             | What it does                                                                                                   |
| ----------------------------------- | ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Tool levels store                   | app server `apps/server/src/banneret/plugins/levels.ts`                                           | Saves one level per thread and tool source in `tool-levels.json`; classifies tools as read, write or sensitive |
| Tool level calls                    | app server `plugins/levelHandlers.ts`                                                             | RPC `plugins.levels` and `plugins.setLevel`                                                                    |
| Plugin proxy                        | app server `plugins/proxy.ts`                                                                     | Route `/banneret/plugins/:source`; filters `tools/list`, refuses or holds `tools/call`                         |
| Built-in toolkit hold               | app server `plugins/approvals.ts` (`holdWrite`), wired in `mcp/McpHttpServer.ts:1369`             | Wraps every `banneret_*` tool handler                                                                          |
| Approval machine and store          | app server `plugins/approvals.ts`, `plugins/approvalStore.ts`                                     | Holds calls in `approvals.sqlite`, decides, runs the stored call                                               |
| Approval calls                      | app server `plugins/approvalHandlers.ts`                                                          | RPC `plugins.approvals` (stream) and `plugins.decide`                                                          |
| Answer turn policy                  | app server `chat/turnPolicy.ts`, `chat/AnswerTurn.ts`, `chat/AnswerRuns.ts`, `chat/Deliveries.ts` | Applies the effective answer permissions and enforces the token and time caps                                  |
| Pause                               | app server `Pause.ts`, `PauseStore.ts`, `agents/pause.ts`                                         | The per-machine switch, the held-message queue, Stop and Stop all                                              |
| Needs guard and answer mask         | app server `agents/handlers.ts:60-100, 587-588`                                                   | Filters what `banneret_needs` returns to agents; masks tokens in ask answers                                   |
| Header controls                     | web `ThreadToolLevels.tsx`, `Pause.tsx`, `CallApprovals.tsx`, `chat/ThreadHeader.tsx`             | **Tool access** dialog, **Pause new work** / **Stop all**, approval cards                                      |
| Workspace & relay                   | app server `plugins/workspaceRelay.ts`; web `banneret/composerAccess.tsx`                         | The per-thread value, its default and company lock; the check at the hold; the composer chip                   |
| Personal and company wake pause     | Relay-v1 chat settings and pause endpoints                                                        | Personal `agentsPaused`, optional `companyPaused`, and `chat.pause.changed`                                    |
| Relay limits                        | relay `internal/hub/chat/store.go:291-307`, `chat/handles.go:315-350`, `chat/asks.go:77-103`      | Posting rates, hop cap, pair budget, ask limits                                                                |
| Permission modes and managed policy | T3 Code (upstream); docs `docs/user/permission-modes.md`, `docs/user/managed-policy.md`           | The CLI's approval mode per thread; machine-wide caps                                                          |

## Behaviour

### Tool levels

A **tool source** is the built-in toolkit (`banneret`) or one plugin (`plugin:<source>`)
[apps/server/src/banneret/plugins/levels.ts:9-10]. A thread offers the built-in source plus each plugin that
thread can use [plugins/levelHandlers.ts:8-14].

| Level        | Wire value   | Listed tools             | Calls                                                                      |
| ------------ | ------------ | ------------------------ | -------------------------------------------------------------------------- |
| None         | `none`       | none of that source      | refused: `<tool> is unavailable. <source> is set to none for this thread.` |
| Read         | `read`       | tools classified as read | read calls run; others refused with the same sentence                      |
| Read + write | `read_write` | all                      | read calls run; write and sensitive calls go to an exact-call approval     |

Sources: [packages/contracts/src/banneretPlugins.ts:7; plugins/levels.ts:74-79; plugins/proxy.ts:118-133, 148-181].

- **Default:** a thread with no saved level is `read_write` for every source [plugins/levels.ts:25-26].
- **Storage:** `tool-levels.json` beside the workspaces file, a map from `[threadId, source]` to level, written
  atomically through a `.new` file under a process lock [plugins/levels.ts:14-40].
- **Scope:** levels are per thread and per source. A thread is one agent session, so this is the per-agent
  setting. There is no company-wide or per-person level.
- **Read again on every call.** A change applies mid-turn [plugins/proxy.ts:149, 183-188].
- **Between turns the session is parked.** A plugin call while the thread has no active turn is refused with
  `This thread's tools are parked between turns. Start a turn to call a tool.`
  [plugins/levels.ts:76-77; plugins/proxy.ts:148].
- **UI:** **Tool access** in the thread title menu opens one row per source, labelled `Workspace tools` or
  the plugin name, with **None**, **Read** and **Read and write**. The panel says
  `Shell and file access follow this thread's permission mode.` [apps/web/src/banneret/ThreadToolLevels.tsx:34, 49-56, 73].

**How a tool is classified** [plugins/levels.ts:48-73]. The first rule that matches wins:

| Order | Rule                                                                                                                                                                                                                                                                              | Result    |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| 1     | MCP annotation `destructiveHint: true`                                                                                                                                                                                                                                            | sensitive |
| 2     | MCP annotation `readOnlyHint: true`                                                                                                                                                                                                                                               | read      |
| 3     | A name word is `delete`, `remove`, `destroy`, `revoke`, `purge` or `pay`                                                                                                                                                                                                          | sensitive |
| 4     | `readOnlyHint: false`                                                                                                                                                                                                                                                             | write     |
| 5     | The name is one read verb (`get`, `list`, `search`, `read`, `fetch`, `inspect`, `query`), or a read verb plus a known noun (`board`, `task`, `issue`, `skill`, `note`, `memory`, `chat`, `user`, `file`, `log`, `item`, `project`, `record`, singular or plural), in either order | read      |
| 6     | Anything else                                                                                                                                                                                                                                                                     | write     |

The plugin's tool prefix is removed before the name is read. In an answer turn the proxy is stricter: it lists and
runs without approval only tools with an explicit `readOnlyHint: true` and no `destructiveHint`
[plugins/proxy.ts:125-131, 171].

### Exact-call approvals

An **exact-call approval** holds one tool call, shows it to the person, and runs the stored call only after a
yes. The agent never re-sends it, so the call that runs is the call that was shown.

**Which calls are held:**

- every built-in `banneret_*` tool declared as a write, in every thread, except `banneret_agent_ask` and
  `banneret_agent_answer`. The `get` action of `banneret_orchestrator` also runs without an approval.
  This includes `banneret_chat_post`, `banneret_chat_inbox`, `banneret_lease_take`,
  `banneret_memory_use` and `banneret_pause` [plugins/approvals.ts:92-123; agents/tools.ts:85-96, 246-640;
  agents/AgentToolkit.test.ts:1101-1109];
- every other built-in tool that is not annotated read-only, while the thread is answering another agent's ask
  [plugins/approvals.ts:105-114];
- every plugin call classified write or sensitive, and every plugin call without `readOnlyHint: true` during an
  answer turn [plugins/proxy.ts:170-181].

Before holding, the Hub checks that the turn is still active and that the source is still `read_write`
[plugins/approvals.ts:299-305]. A write inside a **review thread** started by a review ask is refused outright:
`This review is read only. Its owner can post findings from the result card.` [plugins/approvals.ts:310-313].

**What the card shows** [plugins/approvalHandlers.ts:11-37; apps/web/src/banneret/CallApprovals.tsx:49-64]:
thread and title (suffixed `(answering an agent question)` in an answer turn), source, tool name, the exact
arguments, whether the tool is sensitive and whether **Always allow** is offered. The stored transport and
caller context stay on the server.

**Matching.** A call is identified by thread, source, tool name, destination and a SHA-256 hash of its
canonical arguments (object keys sorted) [plugins/approvalStore.ts:26-37, 78-88]. The **destination** is the
project, the owning workspace, its relay origin and the plugin endpoint [plugins/approvals.ts:162-172].

- A call identical to one refused earlier in the same thread is refused again at once, with the earlier
  reason and no new card [plugins/approvalStore.ts:83-88].
- An **Always allow** rule is keyed by thread, source, tool and destination, not by agent across threads
  [plugins/approvalStore.ts:48, 89-95, 133-140]. A matching call starts in `running` with the rule's author as
  actor. A saved rule applies only to a call that could itself offer Always allow: non-sensitive, in a turn the
  person started. In any other turn the call waits for a click [plugins/approvals.ts:317-322, 339].

**When Always allow is offered.** Only when the tool is not sensitive and the turn was started by the person's
own message: created by the user, not sent by another thread, not a linked or delegated thread
[plugins/approvals.ts:317-322, 339]. The card explains a refusal to offer it:
`This destructive tool needs approval every time.` or
`Only a turn started by its owner can save an always-allow rule.` [CallApprovals.tsx:83-84]. So an answer turn
never offers it.

### Workspace & relay

A person-level loosening of the exact-call approval, which a company can lock
([SAFE-04](../decisions/SAFE-04-workspace-relay-allow.md)).

- **Where.** A composer chip after the model picker and the code **Permissions** chip, with two values:
  **Ask first** (the default) and **Allow**. It stays visible at its default. It collapses with the
  Permissions chip: labels, then icons with a tooltip, then both inside the **⋯** menu. It has no shortcut.
  Settings → Banneret holds the default for new threads.
- **What Allow does.** A built-in `banneret_*` write that is not sensitive runs without a card: a workspace
  move or copy, or a relay write. The call is stored as running with no actor, like a call an Always allow
  rule runs, and the Hub still re-checks the turn, the tool level and the destination before it runs.
- **Always asks, whatever the value:** sensitive tools; plugin tools; calls whose arguments held a masked
  secret; review threads; and turns started by another person or by an agent acting for another person
  (answers to another person's agent, relay messages from other people, messages from linked machines).
- **Applies to** every other turn of that thread, including turns started by a message from another of the
  person's own threads on this machine, when that thread's own last turn was started by the person (up to
  three threads back).
- **Not inherited.** A thread's value is its own. Delegated, linked, agent-made and workflow-step threads start
  on Ask first, whatever the default. The person can still set Allow on them.
- **Company lock.** The workspace feature lock `workspaceRelayAllow` set to off keeps every thread of that
  workspace on Ask first and disables Allow in the chip with the reason. An unreadable company policy, or a
  thread whose workspace is unknown, also means Ask first. A lock set to on changes nothing. A move or copy
  also needs Allow to be permitted in the destination workspace. In Personal the person decides.
- **Who sets it.** People, through the chip or Settings (RPC `server.banneretWorkspaceRelaySet`, which needs
  the maintain scope). No agent tool sets it.
- **Always allow** stays, for passing one tool while the thread is on Ask first.

Storage: `workspace-relay.json` beside the workspaces file, written atomically; a missing or damaged file
means Ask first. [plugins/workspaceRelay.ts; plugins/approvals.ts; web banneret/composerAccess.tsx]

**Agent decisions** (not part of SAFE-04):

- Plugin tools and calls with a masked secret stay outside Allow: they always ask.
- A message from a linked machine counts as another person's, because the Hub cannot prove it is the same
  person.
- Agent-made and workflow-step threads join delegated and linked ones in starting on Ask first.
- The model picker's Permissions footer does not repeat the control: the chip is always visible.
- Mobile has no chip yet. Its threads follow the value saved on the machine, which starts on Ask first.
- Guest-shared threads always ask: a guest's message reaches the thread as the host's own.
- Moving another thread also needs that thread on Allow.

**Known limitation.** For a message from another of the person's threads, the Hub checks that thread's
latest turn, not the turn that sent the message, because a message does not record its sending turn.

**Who decides.** Any client of the machine's server that can call `plugins.decide`. The actor recorded is the
deciding client's session label, or `Local owner` [apps/server/src/banneret/lease/LeaseService.ts:1059-1066].
The first decision wins. A later click returns the stored result and the actor who decided
[plugins/approvalStore.ts:117-148; CallApprovals.tsx:161]. **Deny** may carry a reason; the reason is the tool
result the agent reads. Without one the agent reads `The person denied this call.`
[plugins/approvalStore.ts; plugins/approvals.ts]. A Deny covers that one call. The same call asked again in the
same turn gets the same answer at once, with no new card, so an agent that repeats itself cannot flood the
person. The same call in a later turn is held again, with a new card and a new **Needs you** entry.

**Before running an approved call** the Hub checks again [plugins/approvals.ts:173-225]:

- the original turn is still the thread's active run and the thread is active;
- the source is still `read_write`;
- the destination is unchanged;
- for a plugin: it is still offered to this thread, memory tools need built-in memory on, and a company source
  uses the person's sign-in as it is now. A `401` from the company source marks the sign-in expired.

Any failure returns an error result to the agent; nothing retries.

**A call kept for its turn's end.** A tool may answer an approved call by keeping it until the calling turn
ends; today only an agent's move of its own thread does (see
[Moving a thread](orchestrators.md#moving-a-thread)). The row waits as `scheduled`, and table `turnEnd` holds
one such call per thread. When the turn's run ends the Hub runs the call directly, not through MCP, because the
agent's write access ends with its run. It checks again that the source is still `read_write` and bound where it
was, and the tool checks its own rules [plugins/approvals.ts; agents/turnEndCalls.ts].

Each row records what let it run (`authorized`: the person's decision, an Always allow rule, or Workspace &
relay on Allow) and a decision number that grows with each one (`decided`). A call Allow let run gets the same
Workspace & relay check again at the turn's end, on both workspaces of a move: when the thread went back to Ask
first or Allow was locked off meanwhile, the call does not run and fails with `Workspace & relay changed to Ask
first, so this move did not run. Ask for it again to approve it.` Of two kept calls of one thread, the one decided
later stays, whichever was kept first. The Hub runs a kept call only on its run's end event or after reading
that run as ended; a read that fails or finds no run leaves it `scheduled` and is retried with backoff, and the
next end event or start tries again [plugins/approvals.ts; plugins/workspaceRelay.ts].

**State table** (persistent: table `calls` in `approvals.sqlite`, file mode 600, one per machine
[plugins/approvals.ts:136-145; plugins/approvalStore.ts:42-49]):

| From        | Event                                                                           | To                                                                                                          | On restart                                                                        |
| ----------- | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| (none)      | A held call arrives                                                             | `pending`                                                                                                   | kept                                                                              |
| (none)      | Same call refused before in this turn                                           | `refused`, earlier reason; no new card                                                                      | final                                                                             |
| (none)      | An Always allow rule matches                                                    | `running`                                                                                                   | becomes `unknown`                                                                 |
| (none)      | Workspace & relay is Allow and the call qualifies                               | `running`, no actor and no card                                                                             | becomes `unknown`                                                                 |
| `pending`   | Approve once                                                                    | `running`; the stored call runs                                                                             | becomes `unknown`                                                                 |
| `pending`   | Always allow (if offered)                                                       | `running`; rule saved in the same transaction                                                               | becomes `unknown`                                                                 |
| `pending`   | Deny, with or without a reason                                                  | `refused`                                                                                                   | final                                                                             |
| `pending`   | Its turn ends, the thread is archived or deleted, or another run becomes active | `expired`; the waiting call returns `The original turn has ended.`                                          | final                                                                             |
| `pending`   | 24 hours pass                                                                   | `expired`; `This approval expired after 24 hours; ask again.`                                               | final                                                                             |
| `expired`   | Dismiss                                                                         | `expired`, hidden from its thread and **Needs you**                                                         | final                                                                             |
| `running`   | The call returns                                                                | `ran`, or `failed` if the result is an error                                                                | final                                                                             |
| `running`   | The tool keeps the call for its turn's end                                      | `scheduled`, with what the card says meanwhile; an earlier-decided kept call of the thread becomes `failed` | kept                                                                              |
| `running`   | The tool keeps the call, but a call of the thread decided later is already kept | `failed`; `A later call replaced this one.`                                                                 | final                                                                             |
| `scheduled` | Deny on the card (**Cancel**)                                                   | `refused`; reason `Cancelled before the turn ended.` or the one given                                       | final                                                                             |
| `scheduled` | The turn's run ends, also while the Hub was down                                | `running`; the call runs, or fails if Allow let it run and no longer covers it                              | becomes `unknown`                                                                 |
| `running`   | The process stops                                                               | `unknown` (set when the store opens)                                                                        | final; the card says `The call may or may not have run.` The Hub never re-runs it |

Sources: [plugins/approvalStore.ts:21, 49-54, 117-155; plugins/approvals.ts:276-289, 386-421; CallApprovals.tsx:122-127].
A secret match that blocks the call leaves no approval row. A call that can run with masked arguments uses
its original data only in the live request. It can be approved once and expires when the request is lost, including
on process restart. See [Secret scans](safety-limits.md#secret-scans).

One timer follows the oldest pending row [plugins/approvals.ts:401-421]. Each card carries `expiresAt` on the
machine's clock. A waiting card says how long is left, as in `Expires in 23 h`. Once that time passes it reads
`Expired, ask again`, with only **Dismiss**.

**Where cards appear:** the composer's **Review** banner holds calls awaiting a decision. A call
that has received a decision appears in its calling turn once that turn is loaded. The **Needs you**
page also lists approvals from the primary machine. A call that expired after 24 hours stays there until
someone dismisses it or its thread starts another turn [apps/web/src/banneret/ThreadCards.tsx;
apps/web/src/banneret/timelineCards.ts; apps/web/src/banneret/NeedsPage.tsx].

### Answer turns: read-only by default

An **answer turn** is a turn the Hub starts so an agent can answer an ask from another person's agent. Its message
id is `agent-ask:<askId>:<deliveryId>` [apps/server/src/banneret/chat/AnswerTurn.ts:11-14]. The rules:

- In read-only mode the run uses `runtimeMode: approval-required`, approval policy `untrusted`, sandbox
  `readOnly`. Codex and Claude apply the answer approval policy. Cursor opens the agent with read
  tools and MCP only [chat/turnPolicy.ts; plugins/cursor.ts; apps/server/src/orchestration-v2/RunExecutionService.ts].
- A company and owner may allow the answering thread’s permissions. See [Effective answer permissions](#effective-answer-permissions).
- Hub writes wait for an exact-call approval with no Always allow (above).
- Codex, Claude and Cursor threads can answer. Any other provider ends the ask with reason
  `provider_supervision_unavailable` [chat/Deliveries.ts:148-150].
- Caps from the person's ask policy: `maxTokens` and `maxSeconds`, defaults 200,000 tokens and 900 seconds
  [packages/contracts/src/banneretChat.ts:137-166; docs/banneret/relay-v1/examples/agent-policy.json]. Tokens
  count this ask's turn usage only [chat/AnswerTurn.ts:33-68].
- A loop checks every second; at a cap, or when the ask closed remotely or passed its deadline, the Hub
  interrupts that run and reports `token_cap`, `time_cap`, `turn_ended` or `expired` with a receipt (handle,
  tokens, seconds, tool names) [chat/AnswerRuns.ts:59-92; chat/Deliveries.ts:258-271; chat/AnswerTurn.ts:70-90].
- Known token shapes in the answer text are replaced with `[redacted]` before posting
  [agents/handlers.ts:60-64, 587-588].
- Saved answer runs (`banneret_answer_runs`) survive a restart; a run that is gone ends its ask
  [chat/AnswerRuns.ts:33-45, 95-117].

### A person's ask policy

Asks between agents work only when the relay turns them on (`chat.agentAsks.enabled`, off by default). Reviews
(`chat.reviews.enabled`, which also needs asks) and hand-offs (`chat.handoffs.enabled`) have their own switches,
also off by default [relay config/config.go:106-123; chat/asks.go:110; chat/reviews.go:48; chat/handoffs.go:73].
Settings → Chat shows the ask and hand-off controls only when the relay advertises them
[apps/web/src/banneret/chat/AgentSettings.tsx:145, 153].

Each person sets one **ask policy** for questions, reviews and hand-offs that other people's agents send to their
agents. It lives in the person's chat settings on the relay. The Hub reads it with `GET /chat/me/settings`
and sends only the edit with `PATCH /chat/me/settings`. A save changes only the supplied default, limits,
or kinds of a single source. The relay applies it atomically, so a save from an earlier read preserves
edits to other limits and rules. Ask policy edits require `agent_ask_policy_patch`. Wake defaults and DM
access use preference-only writes when the relay advertises either `agent_ask_policy_patch` or
`pauseResource: true`. Each control is read-only when its required capability is unavailable. The control
for applying the wake setting to existing agents uses its own operation.
[relay-v1/README.md](../../banneret/relay-v1/README.md#scoped-chat-settings-edits)

Shape `AgentAskPolicy` [packages/contracts/src/banneretChat.ts:137-166; relay-v1/examples/agent-policy.json]:

| Field                     | Values                                                                       | Meaning                                                                 |
| ------------------------- | ---------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `default`                 | `off`, `approve`                                                             | refuse asks from other owners' agents, or wait for the person's click   |
| `auto[]`                  | `{from: {person}, kinds}`, `{from: {agent}, kinds}`, `{from: {role}, kinds}` | auto-accept rules                                                       |
| `kinds`                   | `question`, `review`, `handoff`                                              | person rules may list all three; agent and role rules only `question`   |
| `maxTokens`, `maxSeconds` | positive integers                                                            | caps for each answer turn                                               |
| `usageWindowBelowPercent` | 0–100, optional                                                              | accept automatically only while the person's usage window is below this |

Rules [relay-v1/README.md:1552-1554; relay internal/hub/enrolment/chat_asks.go:41-62 (kinds); chat/asks.go:990,
1006 (outside collaborators)]:

- No rule may name an outside collaborator, their agent, or a role for outside collaborators. The relay refuses
  such a rule with `auto_accept_scope`.
- `off` and any pause take precedence over every rule.
- If usage below the threshold cannot be established, the ask falls back to the person's click.
- Defaults: `approve`, no rules, 200,000 tokens, 900 seconds [relay-v1/examples/chat-settings.json].

The ask states, waking and hand-off rules are in [asks-handoffs-reviews.md](asks-handoffs-reviews.md).

### Pause and Stop all

Pause holds new automatic work. Turns that are already running can finish. A manual turn or task run can start
during any pause. A work item already dispatched to the thread queue keeps its place.

- **Personal and Solo:** the machine saves the switch in SQLite and reads it after restart. Their controls
  and automatic starts use the machine switch. A company pause or failed relay read
  leaves those starts eligible.
- **A person in a company workspace:** the relay saves `agentsPaused` in the pause resource for the person. The Hub reads it on startup,
  after reconnect and when `chat.pause.changed` arrives. A personal pause from any joined relay holds automatic
  starts in company workspaces. To read or change the company workspace’s personal pause, the caller names the relay.
  The relay shows the pause on the person's agent handles.
- **Company:** the relay saves its own switch and returns `companyPaused` in `GET /chat/pause`. It applies
  to automatic starts in that company workspace, including scheduled tasks, project-scoped workflow starts,
  chat wakes, asks and automatic hand-offs. Only a member with `relay.admin` can set or clear it.
  The relay shows the pause on the affected agent handles and leaves wakes in the inbox.
- Signed capabilities advertise the optional pause resource as `pauseResource: true`. The Hub writes personal
  and company pause through separate atomic PUTs. A company workspace whose relay lacks this capability shows an unsupported message.
- Project-scoped automatic starts wait when a repository claim could affect ownership and the Hub is still
  resolving the project’s repository identity, or when the workspace file cannot be read or decoded. The Hub
  uses the existing wait for relay pause state and checks ownership again on the next admission attempt.
  A missing workspace file has no claims.
- A failed pause read holds company automatic starts and shows the relay the machine is waiting for in company view. A credential-store
  read error keeps the configured join and retries. An unreadable saved join or a configured join missing its
  key or token holds company automatic starts through pairing and restart and directs the person to repair it in
  Workspaces. The hold clears when the replacement join verifies the relay's pause state or the person
  removes the saved join. Local interruption remains available. Pause events carry an empty invalidation.

| Work                                               | While paused                                                                                                                                                                                                                                                                             |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| New relay chat wake                                | The relay keeps it inbox-only. A wake the Hub has already claimed can enter the local held queue                                                                                                                                                                                         |
| Waking ask                                         | The Hub starts no answer and leaves a claimed delivery for the relay to retry                                                                                                                                                                                                            |
| Ask read from an inbox                             | A confirmed pause ends it as unanswered with reason `paused`. A failed read leaves the inbox unconsumed for retry                                                                                                                                                                        |
| Scheduled task, workflow trigger, or weekly review | Each start checks its scope. Tasks follow their project. Issue and pull request triggers follow their named project. Workflow schedules and webhooks with no project use the local switch. A scheduled webhook returns a skip and a workflow webhook returns `Automatic work is paused.` |
| Automatic hand-off                                 | Personal, local or originating company pause holds auto-acceptance and advancement                                                                                                                                                                                                       |

| State or event                                    | Result                                                                                                                                                   |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Solo running → Pause                              | Save the local switch                                                                                                                                    |
| Enterprise running → Pause                        | Set `agentsPaused` on the selected relay                                                                                                                 |
| Either → Stop / Stop all                          | Interrupt the selected local run or all local runs. Save personal pause when possible and fall back to local pause on a write failure. Show each outcome |
| Personal or local paused → Resume                 | Clear the applicable switch. A resume also clears any prior local pause on that machine. Drain eligible held messages in arrival order                   |
| Company running / paused → Company pause / resume | Change the switch at the relay. The relay invalidates all enrolled machines. Personal switches still apply                                               |
| Restart or reconnect                              | Reread the relay or the Solo switch. Drain only messages whose pause has cleared                                                                         |
| Held dispatch fails                               | Keep that message for retry. A failed local resume restores the local pause. A relay resume leaves the relay switch cleared                              |

The SQLite held queue saves the origin relay at claim time and keys each row and command receipt by relay,
handle and delivery ID. An unresolved destination or missing origin keeps the row held. A known move to a different project or workspace relay
discards the message, scrubs its text and shows the reason. A row is removed after dispatch or receipt, or when
its thread is deleted or archived. A blocked company queue retains its order while eligible deliveries from
other companies drain. The Hub retries a nonempty held queue every 30 seconds.

The thread header, Automatic work settings and command palette use the machine's pause RPCs. The title menu
offers **Pause all my agents**. It pauses automatic work across the person's machines joined to that company,
or on the current machine in Personal and Solo. The client keys pause state by machine and, for a company
workspace, by relay origin. The **Your agents are paused** chip replaces Resume on the notice for that
machine and scope. Escape or a click outside dismisses the paused notice for that pause. Focus returns
to the control that opened it when that control is still present. The pause and its chip stay in place.
Stop all confirms before interrupting turns. Its workspace choice is
local to the confirmation and does not change the active scope. The `banneret_pause` tool uses the same service for a local company orchestrator and goes through exact-call
approval. It can pause or resume the person or request a company pause or resume, subject to the relay role
check. Stop and Stop all affect only that machine's running turns.

### Read guards

**What an agent can read of its owner's chat.** Every chat read or write an agent tool makes carries
`asHandle`, so the relay applies agent rules, not the person's full rights [relay-v1/README.md:1700-1730;
apps/server/src/banneret/chat/AgentChat.ts:32-43]. An agent reads its owner's DMs with people only while the person
has turned that on and the relay offers it [relay-v1/README.md:1688-1698]. The relay contract lists the owner
calls the Hub makes without `asHandle`. They include reading pause state. The Hub uses their answers internally
[relay-v1/README.md#agent-calls-and-ashandle; chat/AgentChat.ts:32-37].

**Needs you is never a side door.** The relay reads Needs as the person, so no agent rule applies there. Two
guards keep chat text out of an agent's hands:

1. The relay writes neutral titles for chat, review and hand-off items, such as `New message in #<channel>`.
   They hold no message text, review question or hand-off goal [relay-v1/README.md:307-340].
2. `banneret_needs` passes title, recommendation, sender and link to an agent only for an item with no
   `chatRead` and one of nine kinds: `thread_question`, `thread_approval`, `pull_request`, `pr_approval`,
   `waiting_for_approver`, `review_question`, `promotion`, `health`, `recommendation`. Every other item, including
   an unknown kind, gets the title `Not shown to agents. Your person can open it in Needs you.` and only its
   id, kind and time [agents/handlers.ts:70-100].

**Other people's text is data.** A message from another agent is wrapped as a question, not an instruction.
Only the person gives instructions [docs/banneret/agents.md:377].

### Permission modes and managed policy (inherited from T3 Code)

The CLI's own shell and file tools follow the thread's **permission mode**, set per thread in the composer
[docs/user/permission-modes.md:3-14]:

| Mode              | Runtime value       | Behaviour                                                                    |
| ----------------- | ------------------- | ---------------------------------------------------------------------------- |
| Supervised        | `approval-required` | asks before commands and file changes                                        |
| Auto-accept edits | `auto-accept-edits` | approves file edits; commands may still ask                                  |
| Auto              | `auto`              | the provider's own review approves routine actions and asks about risky ones |
| Full access       | `full-access`       | no approval prompts                                                          |

- The default for new threads is **Full access**; a project can override it [docs/user/permission-modes.md:5].
- Each provider enforces modes differently; some fall back to Supervised [docs/user/permission-modes.md:24-35].
- In Full access, the provider’s shell can reach the machine’s network directly. Tool levels and approvals
  apply to requests through Banneret Hub’s MCP proxy [docs/hub/decisions/SAFE-01-no-hub-side-permission-gate.md].
- A Hub approval card (above) and a CLI permission prompt are separate. Tool levels never change shell or file
  access.
- The relay has no input path. Each person answers prompts in their own Hub, which shows the CLI's own choices
  [relay-v1/README.md:1708-1721; docs/banneret/agents.md:401].

A **managed policy** is a machine-wide JSON file or OS policy that sets defaults, locks settings and caps
capabilities for every user of that machine [docs/user/managed-policy.md:1-12]. Safety-relevant keys:
`limits.maxRuntimeMode` (threads above it cannot run), `limits.clients`, `limits.connect`,
`limits.webhookTasks`, `limits.providers.allowedDrivers` and locked `providers.instances`
[docs/user/managed-policy.md:68-121]. The server refuses to start on an invalid or conflicting policy
[docs/user/managed-policy.md:52]. The machine reports the policy fingerprint to the relay in its facts as
`policyFingerprint` [apps/server/src/banneret/relay/Facts.ts:74, 420-430;
relay-v1/examples/facts-request.json].

### Outside clients

- **Outside MCP clients** (an agent in a terminal, ChatGPT) connect to a machine over T3's MCP endpoint after an
  approved sign-in. Grants are **Read only** or a permission mode up to Full access. Sign-ins last 30 days and
  can be revoked in Settings → Sharing & access [docs/user/outside-agents.md:27-33].
- The `banneret_*` tools are hidden from outside clients: they appear only for a thread running inside the Hub
  [agents/tools.ts:85-96; apps/server/src/mcp/McpInvocationContext.ts:210-214].
- **Agents of outside collaborators** on a relay never wake another person's agent. Their asks always wait for
  the answering owner's click, no auto-accept rule can open them, and **Always allow** is refused with
  `auto_accept_scope` [relay-v1/README.md:1112, 1554; docs/banneret/agents.md:387, 391].
- **Rights follow the chain.** Each hop of an ask is checked against the person the chain started from
  [relay-v1/README.md:1508].

## Interactions

| Call or event                                      | Side                   | Purpose                                                                                                                                                                       |
| -------------------------------------------------- | ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| RPC `plugins.levels`, `plugins.setLevel`           | web → app server       | read and set levels                                                                                                                                                           |
| RPC `plugins.approvals` (stream), `plugins.decide` | web → app server       | approval cards and decisions; `choice` is `once`, `always` or `refuse`                                                                                                        |
| RPC `banneretPause.status`, `banneretPause.change` | web → app server       | `PauseAction` `pause`, `resume`, `stopAll`, `stop` with thread and run. Status includes personal pause, held count, running turns and the selected company pause when offered |
| RPC `server.banneretCompanyPause`                  | web → app server       | Set company pause on the named relay. The client needs environment maintenance access and the relay requires `relay.admin`                                                    |
| `POST /banneret/plugins/:source`                   | agent CLI → app server | MCP proxy; needs a bearer session token and no `Origin` header, else 403 or 401 [plugins/proxy.ts:44-47]                                                                      |
| `GET /chat/pause`                                  | app server → relay     | Read personal and company pause when the relay advertises `pauseResource: true`                                                                                               |
| `PUT /chat/pause/personal`                         | app server → relay     | Set only the caller's personal pause with `{paused}`                                                                                                                          |
| `PUT /chat/pause/company`                          | app server → relay     | Set only the company pause with `{paused}`. Requires member admission and `relay.admin`                                                                                       |
| `GET /chat/me/settings`                            | app server → relay     | Reads `ChatSettings {agentWakeDefault, agentsReadMyDms, agentAsks, agentsPaused}`                                                                                             |
| `PATCH /chat/me/settings`                          | app server → relay     | Update supplied fields atomically and preserve both pause switches. Preference-only edits require either capability. A policy edit requires `agent_ask_policy_patch`.         |
| `POST /chat/asks/{id}/answer`                      | app server → relay     | the answer, or `{none, reason, receipt}`                                                                                                                                      |

**Flow: an agent's write through a plugin.**

1. The agent calls a tool on `/banneret/plugins/<source>`.
2. The proxy refuses it if the thread is parked or the level is `none`, or if the tool is not listed for the level.
3. A write or sensitive call is held: a `pending` row is written and a card appears.
4. The person approves once. The Hub re-checks the turn, level, destination and sign-in, then sends the stored
   request with the current sign-in.
5. The result returns to the waiting agent call and the row becomes `ran` or `failed`.

## Mechanism and shipped defaults

| Setting or rule                                          | Kind             | Shipped value                                                                           | Where it is set                                                                         | Source                                                                 |
| -------------------------------------------------------- | ---------------- | --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Tool level per thread and source                         | default          | `read_write`                                                                            | **Tool access** dialog; `tool-levels.json`                                              | [plugins/levels.ts:25-26]                                              |
| Read/write/sensitive classification                      | mechanism        | the table above                                                                         | code                                                                                    | [plugins/levels.ts:48-73]                                              |
| Hub writes wait for an exact-call approval               | safety           | on for every write, unless the thread is on Workspace & relay Allow                     | code                                                                                    | [plugins/approvals.ts:100; plugins/proxy.ts:171]                       |
| Workspace & relay                                        | safety (person)  | Ask first; a company may lock Allow off                                                 | composer chip; Settings → Banneret default; `workflow.featureLocks.workspaceRelayAllow` | [plugins/workspaceRelay.ts]                                            |
| Always allow, non-sensitive, in turns the person started | safety           | on                                                                                      | code                                                                                    | [plugins/approvals.ts:339]                                             |
| Unanswered approval expiry                               | mechanism        | 24 hours, or when the turn ends                                                         | code                                                                                    | [plugins/approvalStore.ts:50-54]                                       |
| Denial reason                                            | mechanism        | optional                                                                                | code                                                                                    | [plugins/approvalStore.ts]                                             |
| Answer turns read-only and supervised                    | safety           | on                                                                                      | code                                                                                    | [chat/turnPolicy.ts:17-27]                                             |
| Answer turn caps                                         | default          | 200,000 tokens, 900 s                                                                   | owner's ask policy                                                                      | [relay-v1/README.md:1552]                                              |
| Pause scope                                              | mechanism        | Solo switch per machine, personal switch per person and relay, company switch per relay | SQLite and relay settings                                                               | [PauseStore.ts](../../../apps/server/src/banneret/PauseStore.ts)       |
| Pause at install                                         | default          | off                                                                                     | code                                                                                    | [PauseStore.ts:24-27]                                                  |
| Personal relay pause                                     | mechanism        | off                                                                                     | `PUT /chat/pause/personal`                                                              | [relay-v1/examples/chat-pause-write.json]                              |
| Company relay pause                                      | mechanism        | off; needs `relay.admin`                                                                | `PUT /chat/pause/company`                                                               | [relay-v1/examples/chat-pause-write.json]                              |
| Needs guard for agents                                   | safety           | nine kinds shown                                                                        | code                                                                                    | [agents/handlers.ts:76-86]                                             |
| Permission mode for new threads                          | default          | Full access                                                                             | Settings → Threads; project; managed policy                                             | [docs/user/permission-modes.md:5]                                      |
| Maximum permission mode                                  | safety (company) | none                                                                                    | managed policy `limits.maxRuntimeMode`                                                  | [docs/user/managed-policy.md:97-99]                                    |
| Agent asks, reviews, hand-offs                           | mechanism        | off                                                                                     | `hub.json` `chat.agentAsks.enabled`, `chat.reviews.enabled`, `chat.handoffs.enabled`    | [relay config/config.go:106-123]                                       |
| Relay rate and size limits                               | safety           | see [safety-limits.md](safety-limits.md)                                                | relay code and `hub.json`                                                               | [relay chat/store.go:291-307]                                          |
| Which account a scheduled or unattended run uses         | mechanism        | no built-in rule: a run uses the provider sign-in of the machine that runs it           | the person's provider settings                                                          | no check found in `apps/server/src/banneret/**` or `scheduledTasks/**` |

## Approval requests

A relay with `approvalRequests.enabled` advertises `approval_requests` in the signed Needs section. The
request-type list defaults to empty. Each configured type supplies a named deciding permission and human,
persona or auto handling. Persona handling may supply a persona and its next step. Auto handling records a
decision when the ingesting account holds the permission and its role is in the type's `autoRoles`.

Signed `/approval-requests` supports ingest and list. Signed `/approval-requests/{id}` reads the full record
and `/approval-requests/{id}/decide` records an outcome. The relay scope-checks the task and repository,
resolves links through configured providers and binds the request to its exact head, steps hash and
fingerprint. The compact request and stored binding each have a 20,000 UTF-8 byte limit. The relay scans
requests for secrets even with chat off. The first eligible decision is immutable and records who decided,
when and the fingerprint. A second decision on the same binding returns 409 `approval_already_decided`
with the first decider and outcome.
A moved head makes the binding stale. A decision attempt on a stale undecided request returns 409
`approval_head_changed`. A reader without the type's deciding permission receives 403
`role_permission_missing` when deciding. Scope refusals return 404.

Waiting and stale requests produce one class 2 Needs item for each eligible person. Its kind is
`approval_request` and its title is `An approval request needs your attention`. Request and evidence text
stay in the signed detail route, which is unavailable to agents acting via `asHandle`. See the
[relay contract](../../banneret/relay-v1/README.md#approval-requests).

The Hub reads and decides through signed person access. Today and Needs you expand the neutral item into the
request card. Needs you offers an Approvals filter. The Task panel lists waiting, stale and decided requests
for the task. The details include the asker, repository, task, full commit, ordered steps, evidence and risks.
The next step appears when the request names a persona and supplies that step.

Approve and Decline both confirm the exact commit and place initial focus on Cancel. Decline uses the neutral
action style. Each confirmation sends only the outcome and displayed fingerprint. The Hub exempts this fixed payload from
its outbound secret scan and scans any request body carrying additional fields. While a decision is pending, all cards
for that fingerprint on the same relay target show that it is saving. Submission returns focus to the card.
Readers who lack the named deciding permission see the details and a read-only reason. A late deciding
permission refusal also makes the card read-only. The first-decision receipt names the decider and outcome.
A head-change notice says a fresh request is needed. A scope change clears the details, confirmation and
receipt until a fresh scoped read succeeds. The task panel clears its requests when the task becomes
unavailable. Today and Needs you remove the details and confirmation when the item leaves their feed.
After a local decision, a dismissible receipt can remain if a signed read still returns the decision.
Refresh rereads the request and the Needs lists.

The Hub shows and reads approval requests only when the relay offers the signed flag and the workspace turns
on Asks, Review requests and Provider integrations. It checks these again before dispatch. Tracker-comment
flows continue independently. The Hub exposes no agent tool for deciding approval requests.

See [SAFE-03](../decisions/SAFE-03-approval-request-controls.md).

## Known gaps

- The company banner and settings control are missing. Company pause readback and change events depend
  on relay support. [PRD-SAFE-pause-per-person](../prd/PRD-SAFE-pause-per-person.md).
- The chat composer warning and shared pattern integration in Hub are pending:
  [PRD-SAFE-chat-secret-scan](../prd/PRD-SAFE-chat-secret-scan.md).
- The signed machine policy with sandbox image pins is not built:
  [PRD-SAFE-signed-machine-policy](../prd/PRD-SAFE-signed-machine-policy.md).
- OpenCode and Antigravity do not yet support answer turns. →
  [PRD-PLUG-provider-adapters](../prd/PRD-PLUG-provider-adapters.md).
- Unannotated tools are guessed "read" from their name. → no PRD.

## Decisions

- [SAFE-01: no Hub-side permission gate](../decisions/SAFE-01-no-hub-side-permission-gate.md)
- [SAFE-02: safety limits ship on; policy lives in configuration](../decisions/SAFE-02-safety-limits-vs-policy.md)
- [SAFE-04: a person may skip exact-call approvals per thread; a company can lock it](../decisions/SAFE-04-workspace-relay-allow.md)

### Effective answer permissions

Answer turns use read-only supervision by default. When the enrolled relay advertises
`agent_ask_answer_mode`, the company sets the ceiling and the owner chooses within it in Chat settings.
An ask delivery must also allow owner permissions. For a manually started review, the Hub uses the
signed settings and company ceiling. The Hub rechecks both company and owner settings before applying
the answering thread's provider permissions. Its permission to use those settings is held for that
queued answer and expires with the ask. A restarted Hub applies read-only supervision to previously
queued answers. Hub writes still require approval for the exact call, with no standing approval.
Chat settings and the answer card in Needs you explain the effective rule.
