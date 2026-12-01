# Safety: tool access, approvals, Pause and agent limits

**Status:** Approved · 2026-12-01

> Reflects fork `dc78f29f` (0.1.1307) and relay `1b83753c`. Map = shipped and approved.

## What it is

Safety is the set of mechanisms that keep an agent inside what its owner allowed. They protect the agent owner's
machine and usage, secrets and privacy, and the relay itself.

- **Tool levels** limit what a thread may call through the Hub: none, read, or read and write.
- **Exact-call approvals** hold every Hub write until the person approves that one stored call.
- **Answer turns** run read-only when an agent answers another person's agent.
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
| Answer turn policy                  | app server `chat/turnPolicy.ts`, `chat/AnswerTurn.ts`, `chat/AnswerRuns.ts`, `chat/Deliveries.ts` | Forces a read-only, approval-required mode on answer turns; enforces the token and time caps                   |
| Pause                               | app server `Pause.ts`, `PauseStore.ts`, `agents/pause.ts`                                         | The per-machine switch, the held-message queue, Stop and Stop all                                              |
| Needs guard and answer mask         | app server `agents/handlers.ts:60-100, 587-588`                                                   | Filters what `banneret_needs` returns to agents; masks tokens in ask answers                                   |
| Header controls                     | web `ThreadToolLevels.tsx`, `Pause.tsx`, `CallApprovals.tsx`, `chat/AgentSettings.tsx:349-366`    | **Tool access** popover, **Pause new work** / **Stop all**, approval cards                                     |
| Personal and company wake pause     | relay `internal/hub/chat/asks.go:182-219`, `enrolment/chat_asks.go:36-38`                         | `agentsPaused` per person; company pause by `relay.admin`                                                      |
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
- **UI:** the **Tool access** button in the thread header opens one row per source, labelled `Banneret tools` or
  the plugin name, with **None**, **Read** and **Read + write**. The panel says
  `Shell and files follow this thread's CLI permission mode.` [apps/web/src/banneret/ThreadToolLevels.tsx:34, 49-56, 73].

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
  `banneret_agent_answer`. This includes `banneret_chat_post`, `banneret_chat_inbox`, `banneret_lease_take`,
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

**Who decides.** Any client of the machine's server that can call `plugins.decide`. The actor recorded is the
deciding client's session label, or `Local owner` [apps/server/src/banneret/lease/LeaseService.ts:1059-1066].
The first decision wins. A later click returns the stored result and the actor who decided
[plugins/approvalStore.ts:117-148; CallApprovals.tsx:161]. A refusal needs a reason; the reason is the tool
result the agent reads [plugins/approvalStore.ts:124-126; plugins/approvals.ts:379].

**Before running an approved call** the Hub checks again [plugins/approvals.ts:173-225]:

- the original turn is still the thread's active run and the thread is active;
- the source is still `read_write`;
- the destination is unchanged;
- for a plugin: it is still offered to this thread, memory tools need built-in memory on, and a company source
  uses the person's sign-in as it is now. A `401` from the company source marks the sign-in expired.

Any failure returns an error result to the agent; nothing retries.

**State table** (persistent: table `calls` in `approvals.sqlite`, file mode 600, one per machine
[plugins/approvals.ts:136-145; plugins/approvalStore.ts:42-49]):

| From      | Event                                                                           | To                                                                 | On restart                                                                        |
| --------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------ | --------------------------------------------------------------------------------- |
| (none)    | A held call arrives                                                             | `pending`                                                          | kept                                                                              |
| (none)    | Same call refused before in this thread                                         | `refused`, earlier reason                                          | final                                                                             |
| (none)    | An Always allow rule matches                                                    | `running`                                                          | becomes `unknown`                                                                 |
| `pending` | Approve once                                                                    | `running`; the stored call runs                                    | becomes `unknown`                                                                 |
| `pending` | Always allow (if offered)                                                       | `running`; rule saved in the same transaction                      | becomes `unknown`                                                                 |
| `pending` | Refuse with a reason                                                            | `refused`                                                          | final                                                                             |
| `pending` | Its turn ends, the thread is archived or deleted, or another run becomes active | `expired`; the waiting call returns `The original turn has ended.` | final                                                                             |
| `pending` | 24 hours pass                                                                   | `expired`; `This call approval expired.`                           | final                                                                             |
| `running` | The call returns                                                                | `ran`, or `failed` if the result is an error                       | final                                                                             |
| `running` | The process stops                                                               | `unknown` (set when the store opens)                               | final; the card says `The call may or may not have run.` The Hub never re-runs it |

Sources: [plugins/approvalStore.ts:21, 49-54, 117-155; plugins/approvals.ts:276-289, 386-421; CallApprovals.tsx:122-127].
One timer follows the oldest pending row [plugins/approvals.ts:401-421].

**Where cards appear:** in the thread under the timeline [apps/web/src/banneret/chat/AgentSettings.tsx:365],
and on the Needs you page for the primary machine only [CallApprovals.tsx:172-175;
apps/web/src/banneret/NeedsPage.tsx:7].

### Answer turns: read-only by default

An **answer turn** is a turn the Hub starts so an agent can answer an ask from another person's agent. Its message
id is `agent-ask:<askId>:<deliveryId>` [apps/server/src/banneret/chat/AnswerTurn.ts:11-14]. The rules:

- The run's policy is replaced: `runtimeMode: approval-required`, approval policy `untrusted`, sandbox
  `readOnly`. Shell commands and file edits wait for the person, whatever the thread's mode
  [chat/turnPolicy.ts:17-27; apps/server/src/orchestration-v2/RunExecutionService.ts:2301].
- Hub writes wait for an exact-call approval with no Always allow (above).
- Only Codex and Claude threads can answer. Any other provider ends the ask with reason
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
agents. It lives on the relay in the person's chat settings and is edited in Settings → Chat, which writes it with
`PUT /chat/me/settings` [apps/web/src/banneret/chat/AgentSettings.tsx:148-190; relay-v1/README.md:1003].

Shape `AgentAskPolicy` [packages/contracts/src/banneretChat.ts:137-166; relay-v1/examples/agent-policy.json]:

| Field                     | Values                                                                       | Meaning                                                                 |
| ------------------------- | ---------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `default`                 | `off`, `approve`                                                             | refuse asks from other owners' agents, or wait for the person's click   |
| `auto[]`                  | `{from: {person}, kinds}`, `{from: {agent}, kinds}`, `{from: {role}, kinds}` | auto-accept rules                                                       |
| `kinds`                   | `question`, `review`, `handoff`                                              | person rules may list all three; agent and role rules only `question`   |
| `maxTokens`, `maxSeconds` | positive integers                                                            | caps for each answer turn                                               |
| `usageWindowBelowPercent` | 0–100, optional                                                              | accept automatically only while the person's usage window is below this |

Rules [relay-v1/README.md:1535-1537; relay internal/hub/enrolment/chat_asks.go:41-62 (kinds); chat/asks.go:990,
1006 (outside collaborators)]:

- No rule may name an outside collaborator, their agent, or a role for outside collaborators. The relay refuses
  such a rule with `auto_accept_scope`.
- `off` and any pause take precedence over every rule.
- If usage below the threshold cannot be established, the ask falls back to the person's click.
- Defaults: `approve`, no rules, 200,000 tokens, 900 seconds [relay-v1/examples/chat-settings.json].

The ask states, waking and hand-off rules are in [asks-handoffs-reviews.md](asks-handoffs-reviews.md).

### Pause and Stop all

**Pause** is one saved switch per machine. While on, no automatic work starts on that machine. Running turns go on
until they finish or are stopped [apps/server/src/banneret/PauseStore.ts:8-11; docs/banneret/agents.md:480-492].
An Enterprise workspace uses the same per-machine pause; the design in
[PRD-SAFE-pause-per-person](../prd/PRD-SAFE-pause-per-person.md) is a per-person pause that colleagues can see
(see Known gaps).

| Work                                                   | While paused                                                                       | Source                                                 |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------- | ------------------------------------------------------ |
| Chat delivery (mention, DM, follow, answer)            | Stored in the held queue, not sent to the thread                                   | [chat/Deliveries.ts:388-406]                           |
| Ask delivery that wakes                                | Not started; the delivery stays claimed and is not consumed                        | [chat/Deliveries.ts:367-386]                           |
| Ask read from an inbox                                 | Ended as unanswered, reason `paused`                                               | [chat/Deliveries.ts:203-210]                           |
| Scheduled task                                         | Not started (reports nothing started); a webhook trigger fails with the skip error | [PauseStore.ts:91-108]                                 |
| Workflow webhook                                       | Refused with `Automatic work is paused.`                                           | [PauseStore.ts:88-90; workflows/WorkflowEngine.ts:648] |
| Weekly workflow review                                 | Skipped                                                                            | [memory/workflowHandlers.ts:137-145]                   |
| A turn the person starts by hand, or a manual task run | Runs                                                                               | [PauseStore.ts:91-100; docs/banneret/agents.md:492]    |
| Auto-accepted hand-off                                 | Not accepted while the person's relay pause is on                                  | [chat/Handoffs.ts:161]                                 |

**Controls** [apps/web/src/banneret/Pause.tsx:157-212; workspacePaletteItems.tsx:94-104]:

- **Pause new work** / **Resume** in the thread header and in Settings under Automatic work.
- **Pause everything** / **Resume automatic work** in the command palette (the current machine).
- **Stop all**, which asks to confirm: `Pause new work and interrupt every running turn on this machine?`
- **Stop** beside one running turn in the paused banner.
- `banneret_pause`: an agent tool that only turns the pause on. Only a local orchestrator thread may call it,
  otherwise `capability_denied`: `Only a local orchestrator can pause this machine.`
  [agents/handlers.ts:364-383; agents/pause.ts:6-13]. It is itself held for approval like any built-in write.

**State table** (persistent: table `banneret_pause` with one row when paused; queue `banneret_held` with id,
thread, project, body and whether the person wrote it [PauseStore.ts:18-23]; in memory: an admission semaphore
that lets starts run together and makes a switch change wait for them [PauseStore.ts:12-15]):

| From    | Event           | To                                                                                                                                                                                                                         |
| ------- | --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| running | Pause           | paused                                                                                                                                                                                                                     |
| either  | Stop all        | paused; an interrupt is requested for every active run on the machine, side chats included                                                                                                                                 |
| paused  | Stop (one turn) | paused; an interrupt is requested for that run                                                                                                                                                                             |
| paused  | Resume          | running; held messages are sent in arrival order. A message is skipped if its thread is deleted, archived or in another project, or if its command already has a receipt. If sending fails, the switch goes back to paused |
| either  | Restart         | the saved switch. If not paused, held messages are sent at start-up                                                                                                                                                        |

Sources: [apps/server/src/banneret/Pause.ts:26-54; PauseStore.ts:32-78; chat/Deliveries.ts:250-256].
Held messages keep stable command ids, so a crash before removal does not send twice [PauseStore.ts:10, 57-76].
A claimed ask delivery that the Hub skipped returns to pending on the relay after 10 minutes and is claimed
again on the next drain [relay internal/hub/chat/deliveries.go:293].

**Relay pauses.** The relay has two further pauses that act on its side of delivery
[relay internal/hub/chat/asks.go:182-219; docs/banneret/relay-v1/README.md:1095, 1522, 1537]:

- **Personal:** `agentsPaused` in the person's chat settings. Every handle shows it as `paused`. New waking
  deliveries are written inbox-only, and waiting ones become inbox-only. Ending it restores no wake. An ask to
  a paused owner's agent is refused with `agent_ask_paused`.
- **Company:** `PUT /chat/agents/pause` with `{paused}`. Only a person whose role has `relay.admin`, and who is not
  an outside collaborator, may set it. It does the same for every handle.

The Hub reads `agentsPaused` and treats it like its own pause for answer turns and hand-off auto-accept
[chat/Deliveries.ts:206-210; chat/Handoffs.ts:161]. The Hub cannot see the company pause
[relay-v1/README.md:1533]. See Known gaps: no Hub control sets either relay pause.

### Read guards

**What an agent can read of its owner's chat.** Every chat read or write an agent tool makes carries
`asHandle`, so the relay applies agent rules, not the person's full rights [relay-v1/README.md:1683-1713;
apps/server/src/banneret/chat/AgentChat.ts:32-43]. An agent reads its owner's DMs with people only while the person
has turned that on and the relay offers it [relay-v1/README.md:1671-1681]. Five owner lookups are the only calls
without `asHandle`; the Hub uses their answers itself and passes no text to the agent
[relay-v1/README.md:1691-1704; chat/AgentChat.ts:32-37].

**Needs you is never a side door.** The relay reads Needs as the person, so no agent rule applies there. Two
guards keep chat text out of an agent's hands:

1. The relay writes neutral titles for chat, review and hand-off items, such as `New message in #<channel>`.
   They hold no message text, review question or hand-off goal [relay-v1/README.md:293-326].
2. `banneret_needs` passes title, recommendation, sender and link to an agent only for an item with no
   `chatRead` and one of nine kinds: `thread_question`, `thread_approval`, `pull_request`, `pr_approval`,
   `waiting_for_approver`, `founder_question`, `promotion`, `health`, `suggestion`. Every other item, including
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
- A Hub approval card (above) and a CLI permission prompt are separate. Tool levels never change shell or file
  access.
- The relay has no input path. Each person answers prompts in their own Hub, which shows the CLI's own choices
  [relay-v1/README.md:1691-1704; docs/banneret/agents.md:401].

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
  `auto_accept_scope` [relay-v1/README.md:1095, 1537; docs/banneret/agents.md:387, 391].
- **Rights follow the chain.** Each hop of an ask is checked against the person the chain started from
  [relay-v1/README.md:1491].

## Interactions

| Call or event                                      | Side                   | Purpose                                                                                                                                                                   |
| -------------------------------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| RPC `plugins.levels`, `plugins.setLevel`           | web → app server       | read and set levels                                                                                                                                                       |
| RPC `plugins.approvals` (stream), `plugins.decide` | web → app server       | approval cards and decisions; `choice` is `once`, `always` or `refuse`                                                                                                    |
| RPC `banneretPause.status`, `banneretPause.change` | web → app server       | `PauseAction` `pause`, `resume`, `stopAll`, or `stop` with thread and run; returns `PauseStatus {paused, held, running[]}` [packages/contracts/src/banneretPause.ts:6-25] |
| `POST /banneret/plugins/:source`                   | agent CLI → app server | MCP proxy; needs a bearer session token and no `Origin` header, else 403 or 401 [plugins/proxy.ts:44-47]                                                                  |
| `GET/PUT /chat/me/settings`                        | app server → relay     | `ChatSettings {agentWakeDefault, agentsReadMyDms, agentAsks, agentsPaused}` [packages/contracts/src/banneretChat.ts:595-600]                                              |
| `PUT /chat/agents/pause`                           | client → relay         | company pause, `AgentPause {paused}` [relay-v1/openapi.yaml:1624-1647]                                                                                                    |
| `POST /chat/asks/{id}/answer`                      | app server → relay     | the answer, or `{none, reason, receipt}`                                                                                                                                  |

**Flow: an agent's write through a plugin.**

1. The agent calls a tool on `/banneret/plugins/<source>`.
2. The proxy refuses it if the thread is parked or the level is `none`, or if the tool is not listed for the level.
3. A write or sensitive call is held: a `pending` row is written and a card appears.
4. The person approves once. The Hub re-checks the turn, level, destination and sign-in, then sends the stored
   request with the current sign-in.
5. The result returns to the waiting agent call and the row becomes `ran` or `failed`.

## Mechanism and shipped defaults

| Setting or rule                                          | Kind             | Shipped value                                                                 | Where it is set                                                                      | Source                                                                 |
| -------------------------------------------------------- | ---------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| Tool level per thread and source                         | default          | `read_write`                                                                  | **Tool access** popover; `tool-levels.json`                                          | [plugins/levels.ts:25-26]                                              |
| Read/write/sensitive classification                      | mechanism        | the table above                                                               | code                                                                                 | [plugins/levels.ts:48-73]                                              |
| Hub writes wait for an exact-call approval               | safety           | on for every write                                                            | code                                                                                 | [plugins/approvals.ts:100; plugins/proxy.ts:171]                       |
| Always allow, non-sensitive, in turns the person started | safety           | on                                                                            | code                                                                                 | [plugins/approvals.ts:339]                                             |
| Unanswered approval expiry                               | mechanism        | 24 hours, or when the turn ends                                               | code                                                                                 | [plugins/approvalStore.ts:50-54]                                       |
| Refusal needs a reason                                   | mechanism        | on                                                                            | code                                                                                 | [plugins/approvalStore.ts:126]                                         |
| Answer turns read-only and supervised                    | safety           | on                                                                            | code                                                                                 | [chat/turnPolicy.ts:17-27]                                             |
| Answer turn caps                                         | default          | 200,000 tokens, 900 s                                                         | owner's ask policy                                                                   | [relay-v1/README.md:1535]                                              |
| Pause scope                                              | mechanism        | one switch per machine                                                        | code                                                                                 | [PauseStore.ts:18]                                                     |
| Pause at install                                         | default          | off                                                                           | code                                                                                 | [PauseStore.ts:24-27]                                                  |
| Personal relay pause                                     | mechanism        | off                                                                           | `PUT /chat/me/settings`                                                              | [relay-v1/examples/chat-settings.json]                                 |
| Company relay pause                                      | mechanism        | off; needs `relay.admin`                                                      | `PUT /chat/agents/pause`                                                             | [relay chat/asks.go:190-192]                                           |
| Needs guard for agents                                   | safety           | nine kinds shown                                                              | code                                                                                 | [agents/handlers.ts:76-86]                                             |
| Permission mode for new threads                          | default          | Full access                                                                   | Settings → Threads; project; managed policy                                          | [docs/user/permission-modes.md:5]                                      |
| Maximum permission mode                                  | safety (company) | none                                                                          | managed policy `limits.maxRuntimeMode`                                               | [docs/user/managed-policy.md:97-99]                                    |
| Agent asks, reviews, hand-offs                           | mechanism        | off                                                                           | `hub.json` `chat.agentAsks.enabled`, `chat.reviews.enabled`, `chat.handoffs.enabled` | [relay config/config.go:106-123]                                       |
| Relay rate and size limits                               | safety           | see [safety-limits.md](safety-limits.md)                                      | relay code and `hub.json`                                                            | [relay chat/store.go:291-307]                                          |
| Which account a scheduled or unattended run uses         | mechanism        | no built-in rule: a run uses the provider sign-in of the machine that runs it | the person's provider settings                                                       | no check found in `apps/server/src/banneret/**` or `scheduledTasks/**` |

## Known gaps

- Safety limits a company cannot loosen (post rates, hop cap, sizes, channel caps, read-only answer turns):
  [PRD-SAFE-configurable-safety-limits](../prd/PRD-SAFE-configurable-safety-limits.md).
- Pause is per machine; no Hub control sets the personal or company relay pause, so colleagues never see a
  Hub pause: [PRD-SAFE-pause-per-person](../prd/PRD-SAFE-pause-per-person.md).
- Approval requests are limited to one role id, stored only on GitHub and absent from relay-v1 Needs:
  [PRD-SAFE-approvals-by-named-permission](../prd/PRD-SAFE-approvals-by-named-permission.md).
- No secret scan on chat; three drifting pattern lists:
  [PRD-SAFE-chat-secret-scan](../prd/PRD-SAFE-chat-secret-scan.md).
- The signed machine policy with sandbox image pins is not built:
  [PRD-SAFE-signed-machine-policy](../prd/PRD-SAFE-signed-machine-policy.md).
- Answer turns work only on Codex and Claude threads. →
  [PRD-PLUG-provider-adapters](../prd/PRD-PLUG-provider-adapters.md).
- Unannotated tools are guessed "read" from their name. → no PRD.

## Decisions

- [SAFE-01: no Hub-side permission gate](../decisions/SAFE-01-no-hub-side-permission-gate.md)
- [SAFE-02: safety limits ship on; policy lives in configuration](../decisions/SAFE-02-safety-limits-vs-policy.md)
