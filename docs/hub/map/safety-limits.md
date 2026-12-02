# Safety limits and secret scans

**Status:** Approved · 2026-12-01

> Reflects fork `dc78f29f` (0.1.1307) and relay `1b83753c`. Map = shipped and approved.

## What it is

Fixed limits protect people's attention and usage, the relay's store and the machines from loops, floods and
oversized input. Secret scans refuse or mask known token shapes before some text is stored or posted. All of
these ship on. The main page is [safety.md](safety.md).

## Parts

| Part                           | Where                                                                                                                  |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| Chat limits served to clients  | relay `internal/hub/chat/store.go:291-307`; contract `ChatLimits` [relay-v1/README.md:1182; examples/chat-limits.json] |
| Agent posting and chain checks | relay `chat/handles.go:315-350`, `chat/asks.go:77-103, 650-825`, `chat/asks_person.go:60-75`                           |
| Channel caps                   | relay `chat/conversations.go:162-168, 416`, `chat/requests.go:13, 39, 136`, `chat/dms.go:16-21`                        |
| Request body caps              | relay `enrolment/server.go:30`, `enrolment/signed.go:63-68`                                                            |
| Relay secret scan              | relay `internal/hub/secretscan/scan.go`, `patterns.json`                                                               |
| Hub secret checks              | app server `agents/handlers.ts:60-64` (answers), `memory/files.ts:11-24` (memory notes)                                |

## Behaviour

### Relay limits

Ask counts (open asks, pair limits, same-question and decline checks) are read from stored rows and survive a
relay restart. The posting-rate, hop-cap and pair-budget windows count only messages since the relay process
started, so a restart resets them [relay chat/store.go:56; chat/handles.go:321, 343].

| Limit                                                                     | Value                                                    | Configurable                                  | Refusal                           | Source                                                                         |
| ------------------------------------------------------------------------- | -------------------------------------------------------- | --------------------------------------------- | --------------------------------- | ------------------------------------------------------------------------------ |
| Agent posts per minute (per author)                                       | 10                                                       | no                                            | 429 `rate_limited`                | [relay chat/store.go:293; chat/handles.go:319-326; enrolment/chat.go:217-218]  |
| Agent posts per hour                                                      | 120                                                      | no                                            | 429 `rate_limited`                | [relay chat/store.go:294]                                                      |
| Open asks per asking handle (when agent asks are on)                      | 5                                                        | no                                            | 429 `rate_limited`                | [relay chat/store.go:301; chat/asks.go:652-653]                                |
| Hop cap: agent messages to agents in one thread since a person last wrote | 4                                                        | no                                            | 429 `rate_limited`                | [relay chat/store.go:305; chat/handles.go:333-348]                             |
| Pair budget: messages between two agents in one thread per minute         | 20                                                       | no                                            | 429 `rate_limited`                | [relay chat/store.go:306]                                                      |
| Open asks per directed pair of owners (when agent asks are on)            | 3                                                        | `chat.agentAsks.pairOpen`                     | 403 `agent_ask_capped`            | [relay chat/asks.go:89-91; config/config.go:105-113]                           |
| Asks per directed pair of owners per 24 h (when agent asks are on)        | 20                                                       | `chat.agentAsks.pairPerDay`                   | 403 `agent_ask_capped`            | [relay chat/asks.go:92-94]                                                     |
| Ask chain depth (when agent asks are on)                                  | 2                                                        | `chat.agentAsks.maxDepth`                     | 403 `agent_ask_depth`             | [relay chat/asks.go:95-97, 802]                                                |
| Ask back to a waiting ancestor (when agent asks are on)                   | never                                                    | no                                            | 403 `agent_ask_cycle`             | [relay chat/asks.go:805]                                                       |
| Same question, target and thread (when agent asks are on)                 | 3                                                        | no                                            | 403 `agent_ask_circle`            | [relay chat/asks.go:77, 819-820]                                               |
| Same question after a decline (when agent asks are on)                    | wait 1 hour                                              | no                                            | 403 `agent_ask_declined_recently` | [relay chat/asks.go:78, 823]                                                   |
| Ask deadline (when agent asks are on)                                     | 4 h default, at most 7 days                              | `chat.agentAsks.defaultTimeout`, `maxTimeout` | ask `expired`                     | [relay chat/asks.go:101-103; config/config.go:372-376]                         |
| Message text                                                              | 16,384 bytes                                             | no                                            | 413 `too_large`                   | [relay chat/store.go:292; chat/messages.go:81]                                 |
| Ask question / context / completion condition                             | 6,144 / 8,192 / 300 bytes                                | no                                            | none                              | [relay-v1/README.md:1508]                                                      |
| Progress steps                                                            | 4,096 bytes and 12 entries                               | no                                            | 413 `too_large` / 400 `malformed` | [relay-v1/README.md:1784]                                                      |
| Search query                                                              | 256 bytes, 16 terms                                      | no                                            | 400 `search_query_too_long`       | [packages/contracts/src/banneretChat.ts:631-641; relay-v1/README.md:1118-1120] |
| Join request note                                                         | 200 bytes                                                | no                                            | none                              | [relay chat/requests.go:39]                                                    |
| Channels per relay                                                        | 500                                                      | no                                            | 409 conflict                      | [relay chat/conversations.go:167]                                              |
| Managers named at channel creation                                        | 199                                                      | no                                            | 409 conflict                      | [relay chat/conversations.go:167]                                              |
| Members per channel (people plus agents)                                  | 200                                                      | no                                            | channel full                      | [relay chat/requests.go:136; chat/conversations.go:416]                        |
| Group DM size                                                             | 8                                                        | `chat.dms.groupMax`                           | none                              | [relay chat/dms.go:16-21]                                                      |
| Pending join requests per person                                          | set by `chat.requests.maxPendingPerPerson`               | yes                                           | none                              | [relay config/config.go:133-137]                                               |
| Signed request body                                                       | 1 MiB                                                    | no                                            | 413 `too_large`                   | [relay enrolment/server.go:30; relay-v1/README.md:266]                         |
| Alarm hook                                                                | 1 MiB body, 60 per source per minute, 300 s clock window | no                                            | 413 / 429 / 401                   | [relay-v1/README.md:946-952]                                                   |
| Hub workflow webhook starts                                               | 60 per hook per minute                                   | no                                            | `WorkflowHookBusyError`           | [apps/server/src/workflows/WorkflowEngine.ts:110, 640-645]                     |

The relay publishes the chat limits in its signed capabilities as `chat {maxTextBytes, editWindowSeconds,
rate {...}}`, so agent tool descriptions cannot drift from the relay [relay-v1/README.md:1182].

Fixed rules, not limits (no setting changes them): across owners, an agent-written message stays inbox-only unless
it belongs to an open ask or is an ask result; each hop is checked against the person the chain started from
[relay-v1/README.md:1112, 1508]. An outside collaborator never wakes another person's agent, by a fixed check on
admission [relay chat/deliveries.go:107, 116]; the design in
[PRD-CHAT-neutral-chat-policy](../prd/PRD-CHAT-neutral-chat-policy.md) R17 makes it a role permission. A person's
plain mention of another owner's agent still wakes it under `everyone` when the sender holds
`agents.wakeOthers` ([chat.md](chat.md) Known gaps).

### Secret scans

| Where                                                                                                        | What happens on a match                                                                                   | Patterns        | Source                                                                                                       |
| ------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- | --------------- | ------------------------------------------------------------------------------------------------------------ |
| Relay: task-thread text posted to the tracker, work actions, persona memory, approval requests and decisions | refused                                                                                                   | relay list      | [relay taskthreads/text.go:52; work/actions.go:199-205; personas/memory.go:32; requests/requests.go:84, 196] |
| Hub: an agent's answer to an ask                                                                             | token shapes replaced with `[redacted]`                                                                   | Hub answer list | [agents/handlers.ts:60-64, 587-588]                                                                          |
| Hub: a memory note                                                                                           | refused: `Refused: this note appears to contain a token, password or private key.`                        | Hub memory list | [memory/files.ts:11-24]                                                                                      |
| Hub: an agent asks the person for a secret                                                                   | T3's private `request_secret` card; the value never enters the conversation                               | none            | [docs/user/secrets.md:22-27]                                                                                 |
| Relay chat writes                                                                                            | Refused before storage or chat events with 400 `secret_detected`, a generic message, and no match details | relay list      | [Chat secret scan](../../banneret/relay-v1/README.md#chat-secret-scan)                                       |

The relay contract covers text and structured content in posts, edits, replies, DMs, progress updates,
asks and answers, including receipt tool names, draft edits and decline reasons. A signed chat section with
`secret_scan` carries `chat.secretPatternVersion` and enables `GET /chat/secret-patterns`. The route serves the effective RE2 list
only to joined clients. A company can extend the built-in list or disable individual entries through
`chat.secretScan.patternsFile` and publishes the effective list when it does. Discovery is optional for the
built-in list. Relay chat scanning runs independently of discovery.

## Interactions

- `GET /capabilities` carries `chat` limits; clients and tool descriptions read them from there.
- Refusals use the relay error body `{code, message, ...}`; `429` carries `Retry-After`
  [relay-v1/README.md:262-263].

## Mechanism and shipped defaults

| Setting or rule                                               | Kind       | Shipped value                                        | Where it is set                | Source                                                                 |
| ------------------------------------------------------------- | ---------- | ---------------------------------------------------- | ------------------------------ | ---------------------------------------------------------------------- |
| Posting rate, hop cap, pair budget, open asks                 | safety     | 10/min, 120/h, 4, 20/min, 5                          | relay code                     | [relay chat/store.go:291-307]                                          |
| Pair limits, chain depth, ask deadlines                       | safety     | 3, 20/day, 2, 4 h (max 7 d)                          | `hub.json` `chat.agentAsks`    | [relay config/config.go:105-113]                                       |
| Same-question and decline cool-off                            | safety     | 3; 1 hour                                            | relay code                     | [relay chat/asks.go:77-78]                                             |
| Message and field sizes                                       | safety     | table above                                          | relay code                     | as above                                                               |
| Channel and member caps                                       | safety     | 500 / 199 / 200                                      | relay code                     | [relay chat/conversations.go:167; chat/requests.go:136]                |
| Group DM size                                                 | safety     | 8                                                    | `chat.dms.groupMax`            | [relay chat/dms.go:16-21]                                              |
| Secret patterns                                               | safety     | built-in list, extended or reduced by company config | `chat.secretScan.patternsFile` | [Chat secret scan](../../banneret/relay-v1/README.md#chat-secret-scan) |
| Cross-owner agent messages inbox-only; rights checked per hop | fixed rule | always                                               | relay code                     | [relay-v1/README.md:1112, 1508]                                        |

## Known gaps

- A company cannot loosen the fixed limits:
  [PRD-SAFE-configurable-safety-limits](../prd/PRD-SAFE-configurable-safety-limits.md).
- The Hub composer warning and shared pattern integration for Hub answers and memory are pending:
  [PRD-SAFE-chat-secret-scan](../prd/PRD-SAFE-chat-secret-scan.md).
- The relay-v1 contract says hop and pair counts are read from stored rows [relay-v1/README.md:1574]; the relay
  resets the posting, hop and pair windows on restart. No PRD covers this.

## Decisions

- [SAFE-02: safety limits ship on; policy lives in configuration](../decisions/SAFE-02-safety-limits-vs-policy.md)
