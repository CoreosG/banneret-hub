# Safety: tool levels, approvals, Pause and agent limits

**Status:** Approved · 2026-12-01

> Reflects fork `dc78f29f` (0.1.1307) and relay `1b83753c`. Map = shipped and approved.

## What it is

Safety is the set of mechanisms that keep an agent inside what its owner allowed. They protect the agent owner's
machine and usage, secrets and privacy, and the relay itself.

An environment with no company workspace policy uses T3 Code's normal authorization. The Hub adds no
approval cards, waiting tool calls, device codes, or confirmation notices. Pairing tokens, authenticated
sessions and their scopes, MCP bearer and link-session checks, permission modes, and managed policy
limits still apply. The dispatch registry classifies known routes and tools and rejects unregistered entries.

A company turns more on per role with **[Safeguards](#safeguards)**: tools and MCP servers that ask first,
device confirmation, and confirmation for reach across workspaces. Personal and Solo use never has them.

- **Tool levels** limit what a thread may call through the Hub: none, read, or read and write.
- **Exact-call approvals** hold one stored action for a person's decision when the role's safeguards list
  its tool.
- **Answer turns** run read-only by default when an agent answers another person's agent.
- **Pause** stops new automatic work on a machine, or in a company workspace on all of the person's machines
  there; **Stop all** also interrupts the running turns on the machine it was pressed on. Settings → Banneret
  names the row **This machine** or, in a company workspace, **Your machines**.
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

| Part                                | Where                                                                                                              | What it does                                                                                                   |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| Tool levels store                   | app server `apps/server/src/banneret/plugins/levels.ts`                                                            | Saves one level per thread and tool source in `tool-levels.json`; classifies tools as read, write or sensitive |
| Tool level calls                    | app server `plugins/levelHandlers.ts`                                                                              | RPC `plugins.levels` and `plugins.setLevel`                                                                    |
| Plugin proxy                        | app server `plugins/proxy.ts`                                                                                      | Route `/banneret/plugins/:source`; filters `tools/list`, refuses or holds `tools/call`                         |
| Built-in toolkit hold               | app server `plugins/approvals.ts` (`holdWrite`), wired in `mcp/McpHttpServer.ts:1369`                              | Wraps every `banneret_*` tool handler                                                                          |
| Approval machine and store          | app server `plugins/approvals.ts`, `plugins/approvalStore.ts`                                                      | Holds calls in `approvals.sqlite`, decides, runs the stored call                                               |
| Approval calls                      | app server `plugins/approvalHandlers.ts`                                                                           | RPC `plugins.approvals` (stream) and `plugins.decide`                                                          |
| Answer turn policy                  | app server `chat/turnPolicy.ts`, `chat/AnswerTurn.ts`, `chat/AnswerRuns.ts`, `chat/Deliveries.ts`                  | Applies the effective answer permissions and enforces the token and time caps                                  |
| Pause                               | app server `Pause.ts`, `PauseStore.ts`, `agents/pause.ts`                                                          | The machine switch, the person's relay pause, the held-message queue, Stop and Stop all                        |
| Needs guard and answer mask         | app server `agents/handlers.ts:60-100, 587-588`                                                                    | Filters what `banneret_needs` returns to agents; masks tokens in ask answers                                   |
| Header controls                     | web `Pause.tsx`, `CallApprovals.tsx`, `chat/ThreadHeader.tsx`                                                      | **Pause new work** / **Stop all**, approval cards                                                              |
| Banneret settings                   | contracts `banneretThreadSettings.ts`; app server `plugins/threadSettings.ts`; web `banneret/BanneretSettings.tsx` | The resolver, per-thread values, personal defaults and company rules; the check at the hold; the composer chip |
| Personal and company wake pause     | Relay-v1 chat settings and pause endpoints                                                                         | Personal `agentsPaused`, optional `companyPaused`, and `chat.pause.changed`                                    |
| Relay limits                        | relay `internal/hub/chat/store.go:291-307`, `chat/handles.go:315-350`, `chat/asks.go:77-103`                       | Posting rates, hop cap, pair budget, ask limits                                                                |
| Permission modes and managed policy | T3 Code (upstream); docs `docs/user/permission-modes.md`, `docs/user/managed-policy.md`                            | The CLI's approval mode per thread; machine-wide caps                                                          |

## Behaviour

### Safeguards

A company sets them per role in Settings → Accounts → Safeguards
([roles](roles-and-permissions.md#safeguards)). A member's Hub reads its own role's from
`workflow.safeguards` in the relay's enrolled capabilities. One provider answers every gate
(`apps/server/src/banneret/safeguards.ts`, asked through `workspacePolicy.ts`).

| Safeguard               | What it turns on                                                                      |
| ----------------------- | ------------------------------------------------------------------------------------- |
| Approvals               | Listed tools wait for their person's card, for 2, 5, 10 (the default) or 30 minutes   |
| Device confirmation     | Company threads and person-only actions need a [confirmed device](#banneret-settings) |
| Reach across workspaces | An agent needs a person's grant to reach threads of another workspace                 |

- **Off until a company turns it on.** With no company, or none whose role turns anything on, no card, code or
  confirmation appears, and the check reads no thread, project or repository.
- **The list.** A key is a tool name (`pull_request_merge`), `mcp:<server>` or `mcp:<server>/<tool>`. The most
  specific key wins. Anything not listed runs on its own, including tools added later. A tool whose name holds
  a `/` is covered only by `mcp:<server>`. `<server>` is the name the Hub has it under, so an imported server
  goes by the name the import gave it, and a provider's prefixed tool name is never a key.
- **The `co-` prefix is the company's.** A company server is listed as `mcp:<id>`; the name threads run it by,
  `co-<id>`, matches too. A member's own server called `co-<id>` does not match `mcp:<id>` by name, a new plugin
  cannot take the prefix, and the screen's Add list leaves such a server out.
- **No new `co-` server in a company.** On a machine that joined a company, saving or renaming a server in T3's
  MCP settings to a `co-` name fails with "Names starting with co- are reserved for company servers. Choose
  another name." One saved earlier can still be edited or removed [apps/server/src/banneret/companyServerNames.ts].
- **No stand-in for a company server.** A thread with a company server leaves out any server of the member's
  that holds its name, or goes to its address under another name, directly or through a bridge such as
  `mcp-remote`. Scheme, host, port and path are compared. The thread's tool list (`tools.list`) leaves the same
  ones out, and lists none of the member's where the agent gets none: a persona chat, or a thread whose
  company's servers cannot be looked up [apps/server/src/banneret/companyServerNames.ts, apps/server/src/banneret/threadToolList.ts].
- **Same server, another name.** A listed server also matches by address. The Hub keeps each name's addresses
  in `banneret/safeguard-servers.json`; entries are only added, so they can only add cards.
- **Which workspace.** A thread or project takes its own workspace's safeguards. A check that names no
  workspace, or whose workspace cannot be told, applies everything any joined company turns on. With several,
  the shortest wait wins.
- **A relay that stops answering** or sends a value the Hub cannot read leaves the last valid safeguards in
  place, across restarts. The CLI reads the same saved value.
- **Turning one off** lets a waiting call that no longer needs a card run while its turn is open.
- **MCP servers that skip the Hub** (the member's own, unless the MCP gateway routes them) cannot be held. The
  Safeguards screen marks them **Can't be enforced**, judged by the admin's own machine.

#### Opening company work from an unconfirmed device

While a workspace asks for device confirmation, a paired phone, browser or linked machine that nobody has
confirmed gets nothing that workspace owns. Default, Personal and Solo threads work as before. Settings →
Banneret, a company thread opened directly, and the home screen and sidebar of the empty company workspace say
**Confirm this device to open <workspace>**. Once it is confirmed, company threads appear in the list and an open
thread that was refused loads within seconds [apps/server/src/banneret/deviceGate.ts]
[packages/client-runtime/src/state/threads.ts].

| Read path                                         | What an unconfirmed device gets                                   |
| ------------------------------------------------- | ----------------------------------------------------------------- |
| A WebSocket call naming a thread, project, folder | `device_unconfirmed` when any of it is company work               |
| A WebSocket call naming nothing                   | Only the handlers listed in `deviceGateWs.ts`; a feed stays quiet |
| Thread lists and search                           | Company threads and projects left out                             |
| The signed-in HTTP API                            | `device_unconfirmed` (403); the two thread lists filtered         |
| A linked machine's thread tools and transcripts   | No company thread, even one it started or was granted             |

- **Cached lists.** While filtered, the app is sent the whole thread list again rather than the changes since its
  cache, and an open list reloads when a role starts asking.
- **Closed by default.** A new WebSocket handler or HTTP route gives an unconfirmed device nothing until it is
  listed as carrying no company data.
- **Folders.** A call naming a folder is served only inside a known project or worktree, and not when company
  work lies in it or around it.
- **Not covered.** Command-line and agent sessions are not devices. A guest's shared thread keeps its own
  access rules. An attachment link is served by its id, which is only learned by reading the thread.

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
- **UI:** the **Tools** section of [Banneret settings](#banneret-settings) shows each source as a group,
  `Banneret tools` or the plugin name, with an on/off switch. Off sets `none`; on sets `read_write`. Only the
  orchestrator setup sets `read` [apps/web/src/banneret/BanneretSettings.tsx; OrchestratorSetup.tsx].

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
yes. The agent never re-sends it, so the call that runs is the call that was shown. Cards exist only where the
role's [safeguards](#safeguards) list something as Asks first.

**Which calls are held** there:

- A call to a listed tool, MCP server or MCP server tool.
- A call whose row the person set to **Ask** in [Banneret settings](#banneret-settings).
- A call whose arguments held a masked secret.

Everything else runs. A pending call expires after the role's wait and the agent receives
`Waiting for approval timed out after <n> minutes.` An expired approval cannot run the stored call. The card
shows when it expires. An approval leaves **Needs you** when the decision is saved. The thread card records the
execution result. A refusal after approval names the machine and gives its reason.

Before holding, the Hub checks that the turn is still active and that the source is still `read_write`
. It then reads the call's row in [Banneret settings](#banneret-settings): **Off** refuses
the call with `<tool> is off for this thread. Ask the person to change it in Banneret settings.`

An ordinary local thread move runs directly. A move over a link or one that changes an orchestrator role
is held when the list says so. A local move requires a local caller and a target belonging to the person here.
A confirmed incoming link establishes ownership of the threads it started. The destination must be in the
agent’s own workspace, and the lease and scratch ownership rules must pass. A self-move waits for the turn’s
end and stops if the thread moved meanwhile (see [Moving a thread](orchestrators.md#moving-a-thread)). **Agent decision,
pending approval:** a move in a turn that answers another agent's question is refused, `A thread cannot be moved
while answering another agent's question.`, because that turn is not the person's and such a move used to be held. A write inside a **review thread** started by a review ask is refused outright:
`This review is read only. Its owner can post findings from the result card.` [plugins/approvals.ts:310-313].

**What the card shows** [plugins/approvalHandlers.ts:11-37; apps/web/src/banneret/CallApprovals.tsx:49-64]:
thread and title (suffixed `(answering an agent question)` in an answer turn), source, tool name, the exact
arguments, when it expires, whether the tool is sensitive and whether **Always allow** is offered. The stored transport and
caller context stay on the server.

**Matching.** A call is identified by thread, source, tool name, destination and a SHA-256 hash of its
canonical arguments (object keys sorted) [plugins/approvalStore.ts:26-37, 78-88]. The **destination** is the
project, the owning workspace, its relay origin and the plugin endpoint [plugins/approvals.ts:162-172].

- A call identical to one refused earlier in the same thread is refused again at once, with the earlier
  reason and no new card [plugins/approvalStore.ts:83-88].
- An **Always allow** rule is keyed by thread, source, tool and destination, not by agent across threads
  [plugins/approvalStore.ts:48, 89-95, 133-140]. A matching call starts in `running` with the rule's author as
  actor. A saved rule applies only to a call that could itself offer Always allow: non-sensitive, in a turn the
  person started, and only where Auto could apply: never over a company lock, an unreadable company policy or a
  tool the settings do not list. Otherwise the call waits for a click [plugins/approvals.ts].

**When Always allow is offered.** Only for a call the role does not list, with no masked secret, in a turn the
person started: created by the user, not sent by another thread, not a linked or delegated thread. So an answer
turn never offers it. Otherwise the card says `This call needs approval each time.`

### Banneret settings

Where a role lists something as Asks first, each tool also has a value the person may set within what the
company allows ([SAFE-04](../decisions/SAFE-04-workspace-relay-allow.md)).

- **Where.** A composer chip, **Banneret**, after the model picker. It opens a popover built like the model
  picker: a rail with **Relay**, **Tools** and **Memory**, a pane, search over every row, and a footer link to
  Settings → Banneret. Settings → Banneret holds the same sections as the person's own defaults, without the
  thread level. The Memory row is described on [memory](memory.md#memory-boxes).
- **The chip** shows only what this thread changed, the Memory row included: `Banneret · Allow` when the only
  change is Relay on Allow, else `Banneret · N changes`. Company rules and defaults are not changes. When the
  composer's row has no room for their labels, it and the Memory chip show their icons only
  [apps/web/src/components/chat/restingComposerControlsMeasurement.ts].
- **Relay row.** **Allow** (the built-in) or **Ask first**. A tool row that is not set on its own follows it.
- **Tool rows.** One per built-in write tool and per plugin write tool an agent has listed, with **Auto**,
  **Ask** or **Off**. The row shows the plain name, the tool id and where its value came from. Read-only tools
  are not listed. A tool on the role's list shows Ask, locked.
- A held call whose row is Off by the time it runs is refused, even after a person approved it.

**How a value is decided** (`resolveSetting`, used by the approval hold and by every screen). The first rule
that applies wins:

| Order | Layer                   | Value |
| ----- | ----------------------- | ----- |
| 1     | Company locks it Off    | Off   |
| 2     | The role's list         | Ask   |
| 3     | This thread             | Any   |
| 4     | Personal default        | Any   |
| 5     | Company defaults it Off | Off   |
| 6     | Built-in                | Auto  |

- Delegated, linked, agent-made and workflow-step threads skip layers 4 and 5.
- An unreadable company policy, or a thread whose workspace is unknown, makes every row Ask
  (`Company settings unavailable`). The workspace is found from the project's repository identity, read
  directly as a workspace transfer reads it. In Default there is no company layer.
- While a company policy cannot be read (it does not parse or verify, or its saved join is damaged), a tool
  call that changes something is refused in that company's threads, and in threads whose owner cannot be told,
  where no approval list holds it [apps/server/src/banneret/plugins/threadSettings.ts]. The refusal, and a
  settings change refused for the same reason, say `Your company's settings couldn't be read, so this is
  blocked until they can. Try again shortly or ask an admin.`
- An unreadable local settings file (not a missing one) drops the thread and personal layers: rows Ask unless
  the company locks them, the screens show a warning, and no change is saved over the file.
- **Company Off rules** come from `workflow.toolPolicy` in the relay's enrolled capabilities. Only `off` is
  read; what asks first comes from the role's list.
- **Tool sources.** Each source of the thread is a group in the Tools section with an on/off switch; off is the
  tool level `none`.
- **Who sets it.** People, through the popover or Settings (RPC `server.banneretSettingsSet`, which needs the
  maintain scope and a person's session: sessions the CLI issues and MCP clients are refused). No agent tool
  sets it.
- **Always allow** stays, for passing one tool while its row is on Ask.
- **Which session is the person.** When device confirmation policy is enabled, person-only actions
  (this one, plugin approval decisions, memory and lease
  confirmations, open item answers, answers to the CLI's cross-workspace requests, cross-workspace revoke, scratch-owner repair, usage guard changes,
  orchestrator mode and project orchestrator offers) takes one check, in `personSession.ts`. A session counts when
  the server marked it a root (a local desktop bootstrap or the startup link) and it is not a `bot`, or when it came
  from a pairing link or T3 Connect and a counted device confirmed it (`server.banneretPersonDevices`, kept in
  `confirmed-devices.json`). A device type a client claims counts for nothing, and a CLI-issued session never
  counts, whatever subject it was given. The dev token counts only when the server runs from source. An agent
  that mints a link, pairs itself or approves its own Connect request stays unconfirmed. When the desktop
  app attaches to the local service, it reads a private bootstrap credential from that server’s state
  directory. The service accepts the desktop credential only on direct loopback requests. A desktop-launched
  WSL backend can also accept direct requests over its private connection to the Windows host.
- **Confirmed incoming links.** With the device confirmation and cross-workspace grant policies enabled, in
  Settings → Sharing & access, confirm the incoming link separately from the desktop or browser session. The
  agent link proves possession of its signing key before it can establish ownership of threads.
  [Signed owner decisions](machines-and-environments.md#confirmed-devices) can confirm or withdraw a matching
  device or exact incoming pairing across linked hosts.
  A confirmed Full access link can list, read, message and wait on threads across
  workspaces. A confirmed link with a registered signing key can allow its active main orchestrator to organize
  threads and project slots. Person-only actions still require a person's session.
  See [Organization across linked environments](orchestrators.md#organization-across-linked-environments).
- **Device confirmation from a terminal.** With device confirmation policy enabled, `banneret device list`
  lists the pairings and their IDs.
  `banneret device confirm <id>` selects one pairing. Settings → Sharing & access offers to copy
  `banneret device confirm-first` when no session there counts. All three commands require interactive input
  and output and the OS account that owns the Hub data.
  Only the selected session sees a six-digit code in Access. The terminal checks the code against that
  session for five minutes and locks the challenge on the fifth wrong entry. A terminal can resume a challenge
  for the same device with its original code, expiry and attempt count. A challenge for a different device waits
  until the open one expires. The terminal reports the remaining minutes. Success consumes the code and
  confirms the device on that host and makes its proof-key identity available to the owner’s confirmed hosts.
  [apps/server/src/banneret/firstDevice.ts] [apps/server/src/banneret/deviceCli.ts]
  Before it saves the confirmation, the Hub appends the authorization time and device fingerprint to
  `banneret/first-device-audit.jsonl` in the state directory. The machine publishes a confirmation notice.
  The command and its Settings hint become available again when no active session counts. To unconfirm the
  last counting device, confirm another device first. Access on the selected remote machine also lists its
  pending cross-workspace requests. An agent running as the Hub's OS user can use a pseudo-terminal or
  write the local confirmation state directly.
- **Unused pairings.** With device confirmation policy enabled, Settings → Sharing & access offers Revoke stale from a confirmed device with write
  access and asks for confirmation before removing entries. An hourly server sweep applies the same rule
  automatically. A local desktop registration or the duplicate group can also remove older unconfirmed
  localhost desktop attach pairings at any age. A connected session, the current
  session, and a device in an active terminal confirmation challenge are protected. The Hub logs each removal
  with its time, fingerprint and reason in `banneret/pairing-cleanup-audit.jsonl` in the state directory.

Storage: `banneret-settings.json` beside the workspaces file (personal defaults and per-thread values), written
atomically; a missing or damaged file means no settings. Plugin tools are listed once an agent has listed them on
this machine; the list is kept in memory. [contracts banneretThreadSettings.ts; plugins/threadSettings.ts;
plugins/approvals.ts; web banneret/BanneretSettings.tsx]

**Agent decisions** (not part of SAFE-04):

- Calls with a masked secret stay outside Auto: they always ask.
- A message from a linked machine counts as another person's, because the Hub cannot prove it is the same
  person.
- Agent-made and workflow-step threads join delegated and linked ones in skipping the defaults.
- The company's rules travel with the feature locks and follow their pinning, expiry and "last valid policy"
  rules.
- Plugin rows appear only after an agent has listed that plugin's tools on this machine.
- The [native phone apps](desktop-service-cli.md#phones), which are out of scope, have no chip. Their threads follow
  the values saved on the machine.
- Guest-shared threads always ask: a guest's message reaches the thread as the host's own. A turn holding a
  guest's message keeps asking after the share ends.

- The sending turn is kept in memory rather than on the message, so a restart makes such turns ask.
- A relay's deprecated `featureLocks.workspaceRelayAllow` off locks the Relay row to Ask first.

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

Each row records what let it run (`authorized`: the person's decision, an Always allow rule, or its row on
Auto) and a decision number that grows with each one (`decided`).

**State table** (persistent: table `calls` in `approvals.sqlite`, file mode 600, one per machine
[plugins/approvals.ts:136-145; plugins/approvalStore.ts:42-49]):

| From      | Event                                                                           | To                                                                 | On restart                                                                        |
| --------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------ | --------------------------------------------------------------------------------- |
| (none)    | A held call arrives                                                             | `pending`                                                          | kept                                                                              |
| (none)    | Same call refused before in this turn                                           | `refused`, earlier reason; no new card                             | final                                                                             |
| (none)    | An Always allow rule matches                                                    | `running`                                                          | becomes `unknown`                                                                 |
| (none)    | The call's row is Auto and the call qualifies                                   | `running`, no actor and no card                                    | becomes `unknown`                                                                 |
| `pending` | Approve once                                                                    | `running`; the stored call runs                                    | becomes `unknown`                                                                 |
| `pending` | Always allow (if offered)                                                       | `running`; rule saved in the same transaction                      | becomes `unknown`                                                                 |
| `pending` | Deny, with or without a reason                                                  | `refused`                                                          | final                                                                             |
| `pending` | Its turn ends, the thread is archived or deleted, or another run becomes active | `expired`; the waiting call returns `The original turn has ended.` | final                                                                             |
| `pending` | Ten minutes have elapsed since the call was held                                | `expired`; the waiting call returns an approval timeout            | the Hub expires overdue rows when the store opens                                 |
| `expired` | Dismiss                                                                         | deleted                                                            | final                                                                             |
| any       | Its thread is archived or deleted                                               | all the thread's calls and Always rules are deleted                | final                                                                             |
| `running` | The call returns                                                                | `ran`, or `failed` if the result is an error                       | final                                                                             |
| `running` | The process stops                                                               | `unknown` (set when the store opens)                               | final; the card says `The call may or may not have run.` The Hub never re-runs it |

Sources: [plugins/approvalStore.ts:21, 49-54, 117-155; plugins/approvals.ts:276-289, 386-421; CallApprovals.tsx:122-127].
A secret match that blocks the call leaves no approval row. A call that can run with masked arguments uses
its original data only in the live request. It can be approved once and expires when the request is lost, including
on process restart. See [Secret scans](safety-limits.md#secret-scans).

A held call can wait for up to ten minutes from `created`, or until its turn ends. The Hub schedules the next
deadline from stored calls and enforces it in the transaction that records a decision. A thread holds at most 20
calls waiting for a person. A newer one is refused until a decision or an expiry makes room.
[plugins/approvals.ts; plugins/approvalStore.ts; sensitiveCards.ts]

A waiting card reads `Waiting for you` and summarizes the action. For thread actions, it names the destination
and the thread when their labels are available. **Details** opens the exact stored tool name and arguments.
An expired card gives the reason when available and offers **Dismiss**. [CallApprovals.tsx; approvalDisplay.ts]

**Where cards appear:** the composer's **Review** banner holds calls awaiting a decision. A call
that has received a decision appears in its calling turn once that turn is loaded. The **Needs you**
page also lists pending approvals from connected machines the person can maintain in the active workspace.
An expired call leaves **Needs you** and can still be dismissed in its thread [apps/web/src/banneret/ThreadCards.tsx;
apps/web/src/banneret/timelineCards.ts; apps/web/src/banneret/NeedsPage.tsx].

### Answer turns: read-only by default

An **answer turn** is a turn the Hub starts so an agent can answer an ask from another person's agent. Its message
id is `agent-ask:<askId>:<deliveryId>` [apps/server/src/banneret/chat/AnswerTurn.ts:11-14]. The rules:

- In read-only mode the run uses `runtimeMode: approval-required`, approval policy `untrusted`, sandbox
  `readOnly`. Codex and Claude apply the answer approval policy. Cursor opens the agent with read
  tools and MCP only [chat/turnPolicy.ts; plugins/cursor.ts; apps/server/src/orchestration-v2/RunExecutionService.ts].
- The thread's owner may let answers use the answering thread’s permissions. See
  [Effective answer permissions](#effective-answer-permissions).
- When workspace approvals are enabled, Hub writes wait for an exact-call approval with no Always allow.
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

| Field                     | Values                                                                       | Meaning                                                                   |
| ------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `default`                 | `off`, `approve`                                                             | refuse asks from other owners' agents, or wait for the person's click     |
| `auto[]`                  | `{from: {person}, kinds}`, `{from: {agent}, kinds}`, `{from: {role}, kinds}` | auto-accept rules                                                         |
| `kinds`                   | `question`, `review`, `handoff`                                              | person rules may list all three; agent and role rules only `question`     |
| `maxTokens`, `maxSeconds` | positive integers                                                            | caps for each answer turn                                                 |
| `autoDecision`            | `relay`, `owner_machine`                                                     | who accepts an ask that matches a rule: the relay, or the owner's machine |

Rules [relay-v1/README.md:1552-1554; relay internal/hub/enrolment/chat_asks.go:41-62 (kinds); chat/asks.go:990,
1006 (outside collaborators)]:

- No rule may name an outside collaborator, their agent, or a role for outside collaborators. The relay refuses
  such a rule with `auto_accept_scope`.
- `off` and any pause take precedence over every rule.
- With `owner_machine`, the owner's machine accepts a matching ask only when a budget there allows it; when usage
  cannot be read, the ask waits for the person's click ([chat.md](chat.md), "Auto-accept budgets").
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
- **In the app:** someone with `relay.admin`, on a client with maintenance access, gets a **Company** group above
  Workspace features in Settings → Banneret. **Pause agents…** confirms first; **Resume company work** does not.
  Against a relay without the pause resource the button is disabled and the group says why. A change that fails
  is checked against the relay before the group says nothing changed. Everyone in a paused company, admins
  included, sees a notice above their chats that they can dismiss until the next pause; members get no control
  [apps/web/src/banneret/CompanyPauseControls.tsx].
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
| 30 s after Stop, turn not ended and paused        | Force stop that run and list it in `forceStopped` in the pause status until a resume                                                                     |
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
or on the current machine in Default and named Solo workspaces. The client keys pause state by machine and, for a company
workspace, by relay origin. The **Your agents are paused** chip replaces Resume on the notice for that
machine and scope. Escape or a click outside dismisses the paused notice for that pause. Focus returns
to the control that opened it when that control is still present. The pause and its chip stay in place.
Stop all confirms before interrupting turns. Its workspace choice is
local to the confirmation and does not change the active scope. The `banneret_pause` tool uses the same service for a local company orchestrator and goes through exact-call
approval. It can pause or resume the person or request a company pause or resume, subject to the relay role
check. Stop and Stop all affect only that machine's running turns.

A run that ignores Stop gets a 30-second grace period. If the provider has still not ended the turn when it
ends, the Hub force stops that turn with the same internal operation as the thread's **Force stop**, which can
end the agent process. This holds even if a newer run has started on the thread. A queued follow-up then starts
on a new agent session. A newer run already on the old session ends as failed with it, because closing the
session is the only way to end the old turn. A process shared with other working threads is left running. Resume during the grace period cancels this, including a
resume from another of the person's machines. A failed pause read does not cancel it. A second Stop keeps the
first deadline. The pause status lists the runs force stopped since the last resume, and the server logs each
one. The pending force stop is held in memory, so a server restart drops it. Threads have no tool for force
stop: upstream's `t3_thread_force_stop` is offered to outside MCP clients only
[[Pause.ts](../../../apps/server/src/banneret/Pause.ts)].

A thread's own **Stop** never kills anything by itself. It stays pending until the turn ends, whether or not
the provider answered it
[[ProviderTurnControlService.ts](../../../apps/server/src/orchestration-v2/ProviderTurnControlService.ts)].

| State or event                                    | Result                                                                                        |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Stop                                              | The thread reads **Stopping**. Follow-ups stay queued                                         |
| The provider ends the turn, or its session closes | The run ends as interrupted                                                                   |
| Turn still open 30 s after Stop                   | The thread reads **Agent not responding to Stop** and offers **Force stop**                   |
| The provider ends the turn after that             | The run ends as interrupted and the notice goes away                                          |
| Force stop                                        | The agent's processes are stopped and the run ends as interrupted. Queued follow-ups then run |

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
- **No company limit.** A company never limits a person's permission mode. Threads in a company workspace offer the
  same modes as any other, threads that reach company servers included. A server with auth `none` trusts the
  machine's network, so a Full access shell reaches it around the Hub
  [decisions/SAFE-05-companies-dont-control-permission-mode.md].
- **Per-person token.** A server that asks for each person's own token, pasted or
  [issued by the relay](plugins-and-capabilities.md#signing-in-to-a-company-source), refuses a shell that has
  none. This is not a sandbox: the Hub's secrets and machine key are files the person's own OS user can read, so
  an agent that deliberately reads them can take the token or get its own.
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

A company can also publish a **signed machine policy**, signed with an admin key the relay never holds; a
machine gets the public half when it joins. Without that key, nothing changes. Its fingerprint replaces the
managed policy's in `policyFingerprint`. It carries only:

| Key                                    | Effect                                                                                                                                                                                                                                                                                                                           |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sandboxImages`                        | The only images a sandbox on a shared machine starts from                                                                                                                                                                                                                                                                        |
| `limits.providers.allowedDrivers`      | In that company's workspace, a turn with another provider does not start, and the thread says "<company>'s policy does not allow <provider> in this workspace." Titles, commit messages and other generated text there come from an allowed provider, or not at all. So does [memory work](memory.md#memory-models) on its chats |
| `limits.worktreeLayoutCommands: false` | No `worktreeLayout` command of a project in that workspace runs                                                                                                                                                                                                                                                                  |

- **The stricter wins.** The machine's own managed policy still applies in full; the signed one only adds
  refusals. No key limits the permission mode, and a document with any other key is refused.
- **Which workspace.** As for [safeguards](#safeguards): a thread or project the Hub cannot place takes every
  joined company's limits [apps/server/src/banneret/safeguards.ts].
- **A document that fails verification** turns the workspace's company features off on that machine until one
  verifies. The limits already applied stay.
- **Key rotation.** The admin publishes a record the current key signed, naming the next one. A machine stores
  the next key once a policy signed with it verifies and refuses the old one from then on. A machine that
  missed two rotations needs a new join.

[apps/server/src/banneret/relay/MachinePolicy.ts; relay-v1/README.md, "Signed machine policy"].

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
3. The Hub verifies the turn, tool access, destination and sign-in and sends the call.
4. With workspace approvals enabled, the Hub first stores the call and waits for a decision. A permitted
   call is checked again before sending. The result goes back to the caller and the row records the outcome.

## Mechanism and shipped defaults

| Setting or rule                                          | Kind                | Shipped value                                                                           | Where it is set                                                                      | Source                                                                 |
| -------------------------------------------------------- | ------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| Tool level per thread and source                         | default             | `read_write`                                                                            | Banneret settings source switch; `tool-levels.json`                                  | [plugins/levels.ts:25-26]                                              |
| Read/write/sensitive classification                      | mechanism           | the table above                                                                         | code                                                                                 | [plugins/levels.ts:48-73]                                              |
| Tools that ask first                                     | safety (company)    | none                                                                                    | the role's `safeguards`                                                              | [safeguards.ts]                                                        |
| Banneret settings (Relay row and tool rows)              | safety (person)     | shown only where the role lists something                                               | composer chip; Settings → Banneret defaults                                          | [plugins/threadSettings.ts]                                            |
| Always allow, unlisted calls in turns the person started | safety              | on                                                                                      | code                                                                                 | [plugins/approvals.ts]                                                 |
| Unanswered approval expiry                               | safety (company)    | 10 minutes, or when the turn ends                                                       | the role's `safeguards`: 2, 5, 10 or 30 minutes                                      | [plugins/approvals.ts]                                                 |
| Denial reason                                            | mechanism           | optional                                                                                | code                                                                                 | [plugins/approvalStore.ts]                                             |
| Answer turns read-only and supervised                    | safety (per person) | on                                                                                      | owner's ask policy                                                                   | [chat/turnPolicy.ts:17-27]                                             |
| Answer turn caps                                         | default             | 200,000 tokens, 900 s                                                                   | owner's ask policy                                                                   | [relay-v1/README.md:1552]                                              |
| Pause scope                                              | mechanism           | Solo switch per machine, personal switch per person and relay, company switch per relay | SQLite and relay settings                                                            | [PauseStore.ts](../../../apps/server/src/banneret/PauseStore.ts)       |
| Pause at install                                         | default             | off                                                                                     | code                                                                                 | [PauseStore.ts:24-27]                                                  |
| Personal relay pause                                     | mechanism           | off                                                                                     | `PUT /chat/pause/personal`                                                           | [relay-v1/examples/chat-pause-write.json]                              |
| Company relay pause                                      | mechanism           | off; needs `relay.admin`                                                                | `PUT /chat/pause/company`                                                            | [relay-v1/examples/chat-pause-write.json]                              |
| Needs guard for agents                                   | safety              | nine kinds shown                                                                        | code                                                                                 | [agents/handlers.ts:76-86]                                             |
| Permission mode for new threads                          | default             | Full access                                                                             | Settings → Threads; project; managed policy                                          | [docs/user/permission-modes.md:5]                                      |
| Maximum permission mode                                  | mechanism           | none; no company or relay setting                                                       | the machine's managed policy `limits.maxRuntimeMode`                                 | [docs/user/managed-policy.md:97-99]                                    |
| Agent asks, reviews, hand-offs                           | mechanism           | off                                                                                     | `hub.json` `chat.agentAsks.enabled`, `chat.reviews.enabled`, `chat.handoffs.enabled` | [relay config/config.go:106-123]                                       |
| Relay rate and size limits                               | safety              | see [safety-limits.md](safety-limits.md)                                                | relay code and `hub.json`                                                            | [relay chat/store.go:291-307]                                          |
| Which account a scheduled or unattended run uses         | mechanism           | no built-in rule: a run uses the provider sign-in of the machine that runs it           | the person's provider settings                                                       | no check found in `apps/server/src/banneret/**` or `scheduledTasks/**` |

### Sensitive dispatch

The dispatch registry classifies HTTP routes, WebSocket methods, MCP tools and workflow forge actions.
Authentication and tool access still apply to every call, and unknown routes and built-in tools are denied.
Gateway tools come from the configured upstream and require a credential bound to the calling thread
and server. Linked sessions retain their access ceilings and narrower modes. Below Full access, links
can reach only the threads their link started.

With device confirmation on, sensitive HTTP and WebSocket actions require a verified session. The action's
inputs determine whether it needs the check. With approvals on, a call the role lists needs a person's card
bound to the action, destination and payload.

A linked machine's write to a listed tool is held by the receiving Hub, which issues a signed, single-use proof
after its person approves the same call. The proof expires after 60 seconds and binds the authenticated link,
action, payload, sender claim and mode limits. A peer calling without the required proof is refused. A
background operation without a local thread places its card in the verified person's Default workspace's Needs
you list.

The upstream MCP gateway forwards authorized tool calls directly. A server or tool the role lists waits for a
card first.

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

- An unconfirmed device's company workspace looks empty and does not say why.
- The company banner and settings control are missing. Company pause readback and change events depend
  on relay support. [PRD-SAFE-pause-per-person](../prd/PRD-SAFE-pause-per-person.md).
- The signed machine policy has no relay side yet, and the model picker still offers a provider its limit
  refuses:
  [PRD-SAFE-signed-machine-policy](../prd/PRD-SAFE-signed-machine-policy.md).
- A company server with auth `none` accepts any process on a member's machine, an agent's shell in Full access
  included. Only a per-person sign-in on the server refuses it:
  [plugins-and-capabilities.md](plugins-and-capabilities.md#signing-in-to-a-company-source).

## Decisions

- [PRD: safeguards per role](../prd/PRD-SAFE-workspace-policy-per-role.md)
- [SAFE-01: no Hub-side permission gate](../decisions/SAFE-01-no-hub-side-permission-gate.md)
- [SAFE-02: safety limits ship on; policy lives in configuration](../decisions/SAFE-02-safety-limits-vs-policy.md)
- [SAFE-04: a person may set exact-call approvals per thread and per tool; a company can set or lock them](../decisions/SAFE-04-workspace-relay-allow.md)
- [SAFE-05: companies don't control the permission mode](../decisions/SAFE-05-companies-dont-control-permission-mode.md)

### Effective answer permissions

Answer turns use read-only supervision by default. The thread's owner may choose, in Chat settings, to let answers
use the answering thread's own permission mode. The relay keeps that choice with the owner's ask policy, and no
company setting limits it (agent decision, pending review). An ask delivery must carry the same choice. For a
manually started review, the Hub uses the signed settings. The Hub rechecks the owner's choice before applying the
answering thread's provider permissions. Its permission to use them is held for that queued answer and expires
with the ask. A restarted Hub applies read-only supervision to previously queued answers. When workspace approval
policy is enabled, Hub writes in answer turns require approval for the exact call.
Chat settings and the answer card in Needs you explain the effective rule.
