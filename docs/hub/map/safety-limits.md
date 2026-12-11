# Safety limits and secret scans

**Status:** Approved · 2026-12-01

> Reflects fork `dc78f29f` (0.1.1307) and relay `1b83753c`. Map = shipped and approved.

## What it is

Fixed limits protect people's attention and usage, the relay's store and the machines from loops, floods and
oversized input. Secret scans refuse or mask known token shapes before some text is stored or posted. All of
these ship on. The main page is [safety.md](safety.md).

## Parts

| Part                           | Where                                                                                                                                 |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| Chat limits served to clients  | relay `internal/hub/chat/store.go:291-307`; contract `ChatLimits` [relay-v1/README.md:1182; examples/chat-limits.json]                |
| Agent posting and chain checks | relay `chat/handles.go:315-350`, `chat/asks.go:77-103, 650-825`, `chat/asks_person.go:60-75`                                          |
| Channel caps                   | relay `chat/conversations.go:162-168, 416`, `chat/requests.go:13, 39, 136`, `chat/dms.go:16-21`                                       |
| Request body caps              | relay `enrolment/server.go:30`, `enrolment/signed.go:63-68`                                                                           |
| Secret scans                   | Hub `apps/server/src/banneret/safety/patterns.json`, relay `internal/hub/secretscan/patterns.json`                                    |
| Hub secret checks              | app server `chat/AgentChat.ts` (agent writes and answers), `memory/access.ts` (memory notes), `safety/approvalSecrets.ts` (approvals) |

## Behaviour

### Relay limits

Ask counts (open asks, pair limits, same-question and decline checks) are read from stored rows and survive a
relay restart. The posting-rate, hop-cap and pair-budget windows count only messages since the relay process
started, so a restart resets them [relay chat/store.go:56; chat/handles.go:321, 343].

| Limit                                                                     | Value                                                    | Configurable                                  | Refusal                           | Source                                                                         |
| ------------------------------------------------------------------------- | -------------------------------------------------------- | --------------------------------------------- | --------------------------------- | ------------------------------------------------------------------------------ |
| Agent posts per minute (per owner across all handles)                     | 10                                                       | `chat.limits.postsPerMinute`                  | 429 `rate_limited`                | [relay chat/store.go:293; chat/handles.go:319-326; enrolment/chat.go:217-218]  |
| Agent posts per hour                                                      | 120                                                      | `chat.limits.postsPerHour`                    | 429 `rate_limited`                | [relay chat/store.go:294]                                                      |
| Open asks per asking handle (when agent asks are on)                      | 5                                                        | `chat.limits.openAsksPerHandle`               | 429 `rate_limited`                | [relay chat/store.go:301; chat/asks.go:652-653]                                |
| Hop cap: agent messages to agents in one thread since a person last wrote | 4                                                        | `chat.limits.hopCap`                          | 429 `rate_limited`                | [relay chat/store.go:305; chat/handles.go:333-348]                             |
| Pair budget: messages between two agents in one thread per minute         | 20                                                       | `chat.limits.pairPerMinute`                   | 429 `rate_limited`                | [relay chat/store.go:306]                                                      |
| Open asks per directed pair of owners (when agent asks are on)            | 3                                                        | `chat.agentAsks.pairOpen`                     | 403 `agent_ask_capped`            | [relay chat/asks.go:89-91; config/config.go:105-113]                           |
| Asks per directed pair of owners per 24 h (when agent asks are on)        | 20                                                       | `chat.agentAsks.pairPerDay`                   | 403 `agent_ask_capped`            | [relay chat/asks.go:92-94]                                                     |
| Ask chain depth (when agent asks are on)                                  | 2                                                        | `chat.agentAsks.maxDepth`                     | 403 `agent_ask_depth`             | [relay chat/asks.go:95-97, 802]                                                |
| Ask back to a waiting ancestor (when agent asks are on)                   | never                                                    | no                                            | 403 `agent_ask_cycle`             | [relay chat/asks.go:805]                                                       |
| Same question, target and thread (when agent asks are on)                 | 3                                                        | `chat.limits.sameQuestion`                    | 403 `agent_ask_circle`            | [relay chat/asks.go:77, 819-820]                                               |
| Same question after a decline (when agent asks are on)                    | wait 1 hour                                              | `chat.limits.declineCooloff`                  | 403 `agent_ask_declined_recently` | [relay chat/asks.go:78, 823]                                                   |
| Ask deadline (when agent asks are on)                                     | 4 h default, at most 7 days                              | `chat.agentAsks.defaultTimeout`, `maxTimeout` | ask `expired`                     | [relay chat/asks.go:101-103; config/config.go:372-376]                         |
| Message text                                                              | 16,384 bytes                                             | `chat.limits.maxTextBytes`                    | 413 `too_large`                   | [relay chat/store.go:292; chat/messages.go:81]                                 |
| Ask question / context / completion condition                             | 6,144 / 8,192 / 300 bytes                                | no                                            | none                              | [relay-v1/README.md:1508]                                                      |
| Progress steps                                                            | 4,096 bytes and 12 entries                               | no                                            | 413 `too_large` / 400 `malformed` | [relay-v1/README.md:1784]                                                      |
| Search query                                                              | 256 bytes, 16 terms                                      | no                                            | 400 `search_query_too_long`       | [packages/contracts/src/banneretChat.ts:631-641; relay-v1/README.md:1118-1120] |
| Join request note                                                         | 200 bytes                                                | no                                            | none                              | [relay chat/requests.go:39]                                                    |
| Channels per relay                                                        | 500                                                      | `chat.limits.maxChannels`                     | 409 conflict                      | [relay chat/conversations.go:167]                                              |
| Managers named at channel creation                                        | 199                                                      | `chat.limits.maxManagers`                     | 409 conflict                      | [relay chat/conversations.go:167]                                              |
| Members per channel (people plus agents)                                  | 200                                                      | `chat.limits.maxChannelMembers`               | channel full                      | [relay chat/requests.go:136; chat/conversations.go:416]                        |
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

| Where                                                                                 | What happens on a match                                                                                                                                                                                                |
| ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Hub chat composer                                                                     | Before the Hub server forwards a post, edit, reply, DM, answer or decline reason, it checks the content. The composer shows “This message looks like it contains a secret. It was not sent.” The draft stays editable. |
| Hub agent chat writes                                                                 | Posts, asks, replies and progress updates fail with `secret_detected` and the same message. The Hub checks progress before holding an update for later.                                                                |
| Hub agent answers                                                                     | The Hub replaces matches in answer text and choice with `[redacted]`, says so in the answer, and tells the agent.                                                                                                      |
| Hub posts from chat to a tracker                                                      | The Hub checks the text again before posting a message to an issue or posting a review.                                                                                                                                |
| Hub private memory                                                                    | A matching proposal, edit, import or Git copy is refused. A company workspace uses its relay's effective list.                                                                                                         |
| Relay chat writes                                                                     | The relay refuses matching content before storage and events, with HTTP 400 `secret_detected`. The Hub uses the same notice and keeps the draft. The write is attempted once.                                          |
| Relay task-thread text, work actions, persona memory, approval requests and decisions | The relay refuses matching content using the same effective list.                                                                                                                                                      |

Agent replies and asks scan caller-supplied destinations before looking them up. An unknown agent error gives
instructions without repeating the requested handle. Turn details omit the supplied arguments for chat posts,
replies and asks, agent asks, and agent answers. Providers can report arguments before the write policy is known.
Hub call approvals scan chat and memory writes against the destination's policy before storing an approval.
A matching write that the policy would refuse returns the plain secret notice without opening a card. The
approval store masks matches across approval row text on writes and reads, including reasons, notes and
existing rows. An unavailable machine policy blocks the creation of a new approval.
A masked call's original arguments and transport stay in the live request. The call expires if that request is
lost. The Hub scans strings in every kind of activity item before storing or emitting it.

A match never drops a thread item. The matching part is masked and the rest is kept; ids are kept as written.
A message, task result or request card that had a part masked ends with a line that says so. A text that was
only a secret reads “Withheld: looked like a secret.”, and so does an item that cannot be masked. While a
company policy is unavailable, the thread shows “Withheld: could not check for secrets.” in place of new
content and keeps what it had already stored. `t3_thread_send` and `banneret_agent_answer` return a `notice`
to the sender when their text was masked.

The same masking covers the other stored records with free text: sent messages and what is attached to them,
replies, delegated tasks, plans, answers to questions (also while one still waits to reach the provider),
thread titles, error and status text, a guest's waiting message, the history handed to another provider, a
provider's goal, and a run's structured result. While a company policy is unavailable, such a record keeps the
text already stored for it, and new text becomes the “could not check” line.

The agent still gets a sent message as it was sent. The Hub server holds the original in memory only, for the
last 200 messages it had to mask or withhold. A message still waiting when the Hub restarts reaches the agent
as stored, with the matching part masked. If nothing of it is left, its turn fails and asks the sender to send
it again. Editing or resending a masked message starts from the masked text; an unchanged part is still
delivered as sent while the Hub holds it.

The Hub holds the originals of the rest the same way, 200 of each kind: people read the masked text, and the
agent, workflow or recipe that asked gets what was written. After a Hub restart:

- A waiting guest message reaches the agent as stored. If nothing of it is left, Send is refused and says to
  dismiss it and ask the guest to send it again.
- Handed-over history and a goal reach the provider as stored. A Codex goal that was paused until a wake does
  not resume on its own, and a Claude goal's check count stops until Claude reports the goal again.
- A run's result that had a part masked is not returned. Every thread wait that lands on that turn fails, as
  does a workflow step, and a recipe run ends without a result. Each says why.
- An undelivered answer is dropped, as every undelivered answer is on a restart.

The server scans formatted console output and serialized OTLP log bodies. A console entry or OTLP batch
above the 1 MiB size budget or the scanner's match budget is replaced with a fixed notice. Provider event
logs mask matches before writing, including global and rotated files. Per-thread filenames include a hash
of the exact thread ID. Store startup keeps per-thread files and rotations only when their basenames
match the hashed name of a live thread. A committed thread deletion, including one in a project cascade,
drops buffered records, removes the files and rotations for the exact ID, and ignores later writes for that ID.

The server starts a background scrub after publishing readiness. Every change to the effective patterns
queues the latest policy, including a return to a previous policy. At the start of a pass, the store
flushes buffered records, rotates active per-thread and global logs, and resets the sinks. The job
scans that set of closed files outside the store lock. Archives keep their names until retention or
thread deletion removes them. New writes use fresh active files and are masked before storage.

The job reads in 16 KiB chunks, yields to I/O, and replaces records longer than 64 Ki UTF-16 code
units with a redaction notice. It replaces changed archives atomically. A checkpoint matches only
when the full built-in and company policy fingerprint, inode, size, and modification time match.
The job skips matching checkpoints across restarts. File errors retry after 30 seconds. It logs counts
at start, every 50 files, and at the end of each pass.

Before appending terminal history, the Hub scans the bounded persisted file
together with the new chunk and rewrites masked history when the combined text matches.

Local diagnostics use built-in patterns and the current published policies of enrolled companies. If a
company policy is unavailable, the Hub withholds diagnostic content while it waits for the policy. Extracted
attachment text is scanned before caching and whenever a cached sidecar is resolved. A cache lookup deletes
a sidecar that exceeds the match budget. An over-budget extraction returns no text and writes no sidecar.
An MCP app document that needs masking is not cached, so it cannot change meaning; a withheld notice is
shown in its place.

A private Git copy reports a scan refusal without the note key.

The Hub server and relay ship the same built-in list. Before each relay request with a body, including a retry,
the Hub server checks that the policy is current and scans the serialized body. Enrolment starts with the
built-in list. Pairing polls, workspace requests and lease takeovers carry only identifiers and skip scanning.
Role saves and office status edits show the same plain refusal as chat and keep the draft editable.
Refusals include no matched text, details or pattern id.
The private `request_secret` card keeps the entered value outside the conversation.

When signed chat capabilities advertise `secret_scan`, the Hub reads `chat.secretPatternVersion` and gets the
effective list with a signed `GET /chat/secret-patterns`. A company can add patterns or disable built-in entries
using `chat.secretScan.patternsFile`. The published list replaces the built-ins for that enrolment, including
when the list is empty. The Hub caches the list in memory for the advertised version. When the heartbeat reports
a different capabilities version, the Hub drops the cached policy. A fresh, decoded capability response selects
the built-in or published list again. A failed refresh or invalid list keeps writes blocked with a plain reason.
The Hub keeps the draft editable and starts a fresh send after a definite refusal or a change to the draft.
When discovery is off, the Hub uses the built-in list. Solo memory uses the built-in list. Feature switches
control which actions are available.

| Hub scan limit                 |                        Value | When exceeded                                    |
| ------------------------------ | ---------------------------: | ------------------------------------------------ |
| Published pattern document     |                      128 KiB | The list is unavailable and content stays local. |
| Patterns per list              |                          256 | The list is unavailable and content stays local. |
| Match ranges per masked answer | 4,096 across text and choice | The answer is refused as a secret match.         |

[Relay contract](../../banneret/relay-v1/README.md#chat-secret-scan)
[Hub relay policy](../../../apps/server/src/banneret/relay/SecretPolicy.ts)
[Hub scanner](../../../apps/server/src/banneret/safety/secretScan.ts)

## Interactions

- `GET /capabilities` carries `chat` limits; clients and tool descriptions read them from there.
- Refusals use the relay error body `{code, message, ...}`; `429` carries `Retry-After`
  [relay-v1/README.md:262-263].

## Mechanism and shipped defaults

| Setting or rule                                               | Kind       | Shipped value                                        | Where it is set                | Source                                                                 |
| ------------------------------------------------------------- | ---------- | ---------------------------------------------------- | ------------------------------ | ---------------------------------------------------------------------- |
| Posting rate, hop cap, pair budget, open asks                 | safety     | 10/min, 120/h, 4, 20/min, 5                          | `chat.limits`                  | [relay chat/store.go:291-307]                                          |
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
- The relay-v1 contract says hop and pair counts are read from stored rows [relay-v1/README.md:1574]; the relay
  resets the posting, hop and pair windows on restart. No PRD covers this.

## Decisions

- [SAFE-02: safety limits ship on; policy lives in configuration](../decisions/SAFE-02-safety-limits-vs-policy.md)

### Effective company chat limits

The Hub reads the effective limits from the capabilities response to its enrolled, device-signed request.
Without `configurable_limits` the local draft checks use 16,384 UTF-8 bytes per field and 199 additional
channel managers. With the flag the checks use the relay's `maxTextBytes` and `maxManagers`. A hand-off
note uses one combined byte count. Both client and agent writes go through the same checks before sending.
The relay enforces shared channel and membership counts, posting rates, ask counts, repeated asks and
cool-offs, hops and pair rates where it holds the authoritative records. The Hub shows the relay's reason.

A valid capabilities read selects the policy for the enrolled identity. A failed, malformed, expired or
unchanged response keeps the last accepted policy. Leaving the company clears it. After a restart, the
Hub uses the shipped limits until a successful discovery.
