# Relay protocol v1

`openapi.yaml` (OpenAPI 3.1) is the contract between a Banneret Hub server and a central relay.
This folder, `docs/banneret/relay-v1/`, is the canonical specification. Change the contract here first.

`/relay/v1` and the `version` fields name the current shape. Before launch no compatibility is kept.

The fake relay and conformance suite live in `packages/banneret-relay-fake/` (see [FAKE.md](FAKE.md)).
The Go relay mirrors this folder at `internal/hub/contract/relay-v1/` and checks its copy for drift.

`examples/` holds one valid payload per schema. `examples/invalid/` holds payloads the relay must refuse.
`contract.test.ts` here and `contract_test.go` in the mirror check that the schema compiles,
that every valid example validates and decodes into its Go type, and that every invalid example
is refused.

Every call starts from a Hub or a pool host agent. The relay never dials a machine and cannot run anything on one.

Rules marked [Orchestrator] were accepted by the founder on 2026-11-26.

## Endpoints

All under `/relay/v1`.

| Call | Purpose |
|---|---|
| `GET /personas`, `POST /personas/{personaId}` | Signed company persona catalog and commands. Available only when the enrolled capabilities advertise `personas`. |
| `GET /capabilities` | Display name, icon and enrolment entry point for anyone; sections, MCP tools, adapters and `me` for an enrolled caller. |
| `GET /machine-policy` | The company's signed machine policy, when enrolled capabilities advertise `machinePolicy`. See "Signed machine policy". |
| `POST /enroll/start` | Start enrolment with the machine's public key and facts; returns a pairing id, confirm code and browser URL. |
| `POST /enroll/poll` | `pending`, `awaiting_approval`, `approved`, `refused` or `expired`; the device token once, on approval. |
| `GET /machines` | The Team machines list, paged: named machines for viewers with `hub.machinesAll`, all machines for those who also hold `relay.admin`, revoked ones for their owner and holders of `relay.admin`. |
| `DELETE /machines/{machineId}` | Revoke a machine (its owner or a holder of `relay.admin`). |
| `POST /facts` | The heartbeat: machine facts plus activity facts, every 30 seconds. |
| `GET /today` | Needs you, shipped, working, stuck and optionally health. `?since=...` filters shipped work (see below). |
| `GET /needs` | Needs-you items, paged, most urgent first. |
| `GET /orchestrators`; `PUT`, `DELETE` on `/orchestrators/{slot}` | The caller's own orchestrator designations: which machine and thread hold the main orchestrator and each project orchestrator. See "Orchestrator designations". |
| `GET /memory/notes`; `GET`, `PUT`, `DELETE` on `/memory/notes/{id}` | [Private encrypted memory copies](memory-copies.md), scoped to the authenticated person ID, when advertised in enrolled capabilities. |
| `GET /skills` | Signed company skill catalog, available when the enrolled capabilities document includes `skills.registry: true`. Each entry has the plugin kit name, description, full SKILL.md text and a company lock. `bundleSha` names the whole set (see [Served skills](#served-skills)). |
| `GET /repositories` | The company's repository list, paged: `projectKey`, `name`, optional `url`. |
| `GET /events` | Server-sent events: `needs.changed`, `mention`, `chat.changed`, `chat.delivery`, `chat.pause.changed`, `bundle.changed`, `staff.removed`, `capabilities.changed`, `roles.changed`, `reset`. |
| `GET /snapshot/head` | The caller's current snapshot head: the SHA-256 of each snapshot file. |
| `GET /snapshot/files/{sha256}` | One immutable snapshot file, by hash. |
| `GET /chat/secret-patterns` | Signed effective pattern list when chat advertises `secret_scan`. |
| `GET /approval-requests` | Page of visible approval requests when Needs advertises `approval_requests`. |
| `POST /approval-requests` | Ingest an approval request for the current head of a linked change. |
| `GET /approval-requests/{id}` | Read one visible approval request and its decision, if any. |
| `POST /approval-requests/{id}/decide` | Record the first eligible decision on the bound head. |
| `POST`, `DELETE` on `/sources/{sourceId}/token` | The caller's own token for a source with `auth.issuer: relay`. See "Relay-issued source tokens". |
| `POST /sources/{sourceId}/introspect` | A source's own server asks whose token it was sent. Authenticated with that source's secret, not by a Hub. |

## Enrolment

1. The Hub makes an Ed25519 key pair for this server environment and calls `POST /enroll/start` with the public
   key and its machine facts (including T3's `environmentId`).
2. The Hub shows `confirmCode` and opens `browserUrl` in the person's browser. That is a relay page, not an API:
   the person signs in there through the relay's staff directory (GitHub organisation members by default) and
   types the code the Hub shows. The code is never in a URL. The code expires after 10 minutes, or at once on the
   5th wrong code typed for the pairing (`expired`, reason `too_many_attempts`, `expiresAt` the time of that 5th
   attempt).
3. **The confirm page shows the machine.** Before confirming, the page shows the pending machine's label,
   hostname, operating system and `environmentId`, with the warning "Only confirm a code that your own Banneret
   Hub is showing you right now". The person must tick that they recognise the machine. On a relay without a
   network identity check this is the only guard against a phished code, so the page always requires it.
   [Orchestrator]
4. **Optional network identity check.** Relays SHOULD enable one; Banneret's relay does, through Tailscale
   Serve. A relay configured with a network identity source checks the machine's network identity as a second
   factor only; a relay without one skips this step.
   - the relay records the network identity of the machine's `POST /enroll/start`;
   - at confirmation it must be the signed-in person's registered network identity, or the pairing is refused
     with reason `network_identity_mismatch`;
   - every later signed call is checked again, and a mismatch is refused with 403 `network_identity_mismatch`.
5. A person new to the relay waits in `awaiting_approval` until a holder of `relay.admin` approves, for at most 7 days; then the
   pairing is `expired` with reason `approval_expired`. [Orchestrator]
6. The Hub polls `POST /enroll/poll`, no sooner than `retryAfterMs`. `expiresAt` is the deadline of the current
   state (the code while `pending`, the approval while `awaiting_approval`). Once the pairing is `approved`:
   - every poll returns `machineId`, `memberId` and `capabilitiesPublicKey`. It also returns a **fresh token** until a token is used, meaning the relay authenticates
     a signed call made with it;
   - each fresh token replaces the one before it, so only the latest one works; an older one is refused with
     401 `unauthenticated`;
   - after the first call the relay authenticates, or once the machine is revoked, polls still answer `approved` with the same machine, member and key, but without
     `token`.

   So a lost poll reply costs nothing: the Hub polls again. **Hub rule:** if the token is refused with 401
   `unauthenticated` before any call made with it has succeeded, the Hub polls again, stores the fresh token and
   retries.
7. **One representation for outcomes.** A refused or expired pairing is a 200 poll response with `state` and
   `reason`:
   - refused: `declined`, `not_staff`, `network_identity_mismatch`, `environment_enrolled`, and for an outside
     collaborator `outside_grant_lost`, `outside_entry_removed`, `outside_2fa_off`, `outside_identity_mismatch`;
   - expired: `code_expired`, `too_many_attempts`, `approval_expired`.

   Error responses from the enrolment calls mean only a malformed request (400), a missing, malformed or
   failing signature (401), an unknown pairing id (404 `not_found`, poll only), a body over 1 MiB (413), rate
   limiting (429) or an unavailable relay (503), as `openapi.yaml` lists per call. [Orchestrator]

**One token per environment.** A device token belongs to one Hub server environment (`environmentId`) and its
person, not to a workspace. A server may hold several workspaces, but at most one Enterprise workspace per relay.
Re-enrolling an environment that already holds a machine record [Orchestrator]:
- confirmed by the **same owner**: the new enrolment replaces the old machine record, with a new machine id, and
  revokes the old token. This is how a Hub that lost its token or key recovers;
- confirmed by a **different person**: refused with reason `environment_enrolled`. The old machine must be
  revoked first.

## Auth and request signing

Every call except the two enrolment calls and an anonymous `GET /capabilities` sends:

| Header | Value |
|---|---|
| `Authorization` | `Bearer <device token>`. Opaque, bound to one machine. |
| `X-Banneret-Device` | The machine id from enrolment. |
| `X-Banneret-Counter` | Decimal integer, 1–19 digits, at most 9223372036854775807 (int64): Unix time in ms × 1000 + a sequence 0–999. |
| `X-Banneret-Sent-At` | RFC 3339 UTC sending time, ending in `Z`. |
| `X-Banneret-Signature` | Standard base64 (padded) Ed25519 signature by the machine key. |

The enrolment calls send no `Authorization` and no `X-Banneret-Device`, use counter `0`, and are signed with the
key in the start request.

When the optional network identity check is configured, the relay also reads the caller's network identity on
every call (Banneret's relay reads it from Tailscale Serve); it must be the machine owner's registered one (see
Enrolment), or the call is refused with 403 `network_identity_mismatch`. The Hub sends nothing for this.

`GET /capabilities` without an `Authorization` header gets the public document. A call that sends a token which
fails (revoked, unknown, badly signed) is refused with 401 and its code, such as `token_revoked`; it never falls
back to the public document. [Orchestrator]

The signature covers these bytes, joined with `\n` (byte 0x0A), followed by the raw body [Orchestrator]:

```
relay/v1
<METHOD>
<TARGET>          the request target exactly as sent by the Hub: path, plus "?" and the query when there is one
<DEVICE>          the X-Banneret-Device value; empty on enrolment calls
<COUNTER>         the X-Banneret-Counter value as sent
<SENT_AT>         the X-Banneret-Sent-At value as sent
<BODY>            the exact request body bytes; empty when there is none
```

The query is part of TARGET, so it is signed: `GET /today?since=2026-11-26T10%3A00%3A00Z` and `GET /today` have different signatures, and a
proxy cannot add or drop the cutoff.

TARGET is verified byte for byte. Proxies in front of the relay must not rewrite the path or query; a Tailscale
Serve path mount must preserve the `/relay/v1/...` target as the Hub sent it.

**The counter is time-based** [Orchestrator]: the Hub's Unix time in milliseconds × 1000, or its last counter + 1
when that is not higher. It is strictly increasing per machine. The Hub saves its highest counter, at most every
5 seconds. After a restart it waits for its clock to pass the saved counter before it signs, and reports a wrong
clock if that would take more than 2 minutes. Enrolment calls use `0`.

The relay refuses, each with 401:
- a missing or malformed `X-Banneret-Counter`, `X-Banneret-Sent-At` or `X-Banneret-Signature` (including a
  counter above 9223372036854775807, or a non-zero counter on an enrolment call): `bad_signature`;
- a signature that does not verify: `signature_invalid`;
- a sending time more than 2 minutes from its clock: `clock_skew`;
- a counter that repeats or falls below its window: `counter_reused`.

**The counter window.** The relay keeps the 256 highest counters it has accepted from each machine. It refuses a
counter equal to one of them, or below the lowest of them (the 256th highest), and accepts any counter above
that. While it has seen fewer than 256, it accepts any counter that is not a repeat. [Orchestrator]

The 256-counter window lets concurrent requests arrive out of order. This keeps the old devices pairing rule (an Ed25519 key,
standard base64, the method, the path and the raw body, and a 2-minute window) and adds the query, the device,
the counter and the time to the signed bytes, so that `GET` and `DELETE` calls, which have no body, are covered.

### Test vectors

The key is the Ed25519 key from the 32-byte seed `00 01 02 … 1f`. Its public key is
`A6EHv/POEL4dcN0Y50vAmWfk1jCbpQ1fHdyGZBJVMbg=`. Inputs are shown as JSON strings.

| Signing input | Signature |
|---|---|
| `"relay/v1\nPOST\n/relay/v1/enroll/poll\n\n0\n2026-11-26T10:00:00Z\n{\"pairingId\":\"pr_Zk3mN8vQ\"}"` | `rPCodAbBYNrjUCPlH1wWSIwomRnNdT9uQ5PNpAcVBOasEIMXT8gqBrcgHLeYoQQoHvxuaZjRbjBq6GTICT67Dw==` |
| `"relay/v1\nGET\n/relay/v1/needs?cursor=c_eyJvIjoyfQ&limit=20\nm_4fT9wQ\n1795687200000003\n2026-11-26T10:00:00Z\n"` | `RdNPpOkxOTulgldjylwLSDwD3VB04h1yN4PLAyFQkovxCBoDYMAlEXZbnVL62ko3sx/9yyr/eFcB68EzBUIHCQ==` |

## Facts: nothing but facts leaves the Hub

`POST /facts` and everything inside it is closed (`additionalProperties: false`), and every free string has a
pattern. A heartbeat never carries prompts, replies, code, command text, thread or task titles, local paths or
file contents. Shared threads and messages explicitly posted to chat use separate calls.

- **Machine facts:** `environmentId`, `label`, `kind` (`laptop`, `desktop`, `server`, `cloud`), `hostname`, `os`,
  `hubVersion`, `policyFingerprint` (or null), `sandbox {enabled, image}` (image or null). The relay sets the
  owner (from the token) and the last-heard time (from receipt). A machine cannot report either. [Orchestrator]
- **Activity facts:** one per agent session. Each has:
  - a random `sessionId` and an optional `parentSessionId`;
  - T3's `threadId` and a `projectKey`;
  - the `branch` name and an optional `taskId`;
  - `provider` (an open driver kind; known: `claudeAgent`, `codex`, `cursor`), its version and `model`;
  - `state` (`working`, `waiting`, `idle`, `stopped`), with `waiting` (`permission`, `question`, `input`) or
    `stopReason`;
  - the tool `name`, plus an `activity` from a fixed list;
  - `processRunning`, `startedAt`, `lastSeenAt` and `bundleSha`.

  Each heartbeat carries the full current set. A session missing from it has ended.
- **Usage facts (optional `usage`):** one entry per provider login and window on this machine, each
  `{provider, window, usedPercent, resetsAt}`. `provider` is an open string (known: `claude`, `codex`), `window` is an
  open string (known: `5h`, `weekly`, `monthly`), `usedPercent` is a number from 0 to 100 and `resetsAt` is RFC 3339
  UTC or null. No tokens, costs, prompts, content or account identifiers. This feeds per-person usage (P2-11) and nothing else: the relay
  reads it for no ask or hand-off decision. Only the machine owner's own logins are reported. Like activity, each heartbeat carries the full current set.
- **`projectKey`** is `sha256:` plus the lowercase hex SHA-256 of the repository identity `host/owner/name`. For
  example `github.com/example-org/example-app` is lowercased, with no scheme, credentials, port or `.git`. It is
  never the T3 project id and never a path. The relay hashes its configured repository list the same way to match
  projects. [Orchestrator]

## Served skills

Admins edit the company's skills in the relay's storage. The set holds no secrets.

- A company can publish `skills.answerGuidance: true` alongside `skills.registry: true` in enrolled
  capabilities when it owns skills. The optional `answerGuidance` object in `GET /skills` then selects
  guidance for `question` and `review` turns independently. For example,
  `{"question":null,"review":"review-style"}` omits optional question advice and uses the body of
  the locked company skill `review-style` for reviews. The name must identify one locked entry in
  that response. Missing settings, unavailable catalogs and invalid references use shipped advice.
  Guidance concerns the response only. The owner's brief, tool limits, read-only review, verdict and
  human posting requirements still apply. A recipe run uses its own instructions.
- The optional `disabledDefaults` array in `GET /skills` names shipped examples the company removes.
  A Hub omits these before applying the other layers. A same-name replacement still works. Removing
  that replacement leaves the example absent until the company clears its name from the array.
  Missing or empty means all eligible examples are available. Unknown names have no effect. The Hub
  reads this setting on each catalog request. It leaves the installed files and their hash unchanged.
- `bundleSha` in `GET /skills` is the first 40 hex characters of the SHA-256 of these UTF-8 bytes: the skills
  ordered by name, each as name, lock (`1` or `0`), text length in bytes and text, every part followed by a
  newline. A Hub recomputes it and installs nothing from a set that does not match.
- The relay emits `bundle.changed {at, bundleSha}` when the set changes. A Hub also reads the set when its
  event stream opens and on `reset`.
- A machine whose person turned local install on reports `setup {state, bundleSha}` in its machine facts and
  the installed `bundleSha` in its activity facts. `GET /machines` returns `setup`. A Hub sends neither to a
  relay that serves no `bundleSha`.

## Today and visits

The Hub keeps the visit boundary on this device for each workspace. On the first open it requests
`GET /today`. Later it sends an optional UTC timestamp as `GET /today?since=...`. The relay returns
pull requests merged strictly after that time. Without a filter it returns recent merges.
The relay must never persist the timestamp, including in request logs. It stores no visit history.
The working block reports agent sessions and their owners. It has no human activity times.

| Device event | Local visit state | Filter |
|---|---|---|
| First open or cleared browser storage | Save the current open time | None |
| Open after a gap of at least 30 minutes | Use the previous open as the boundary and save the current open time | Previous open |
| Open within 30 minutes | Keep the boundary and update the open time | Same boundary |
| Refresh or restart | Read the saved record for this workspace | Same boundary |

### Working

The working block lists only agents that are working or waiting on someone (`state` is `working` or `waiting`). Idle,
stopped and not-heard-from sessions are left out; Team lists them. A row may carry `since`, the time the agent entered its
state, which changes when the agent changes state. It is an agent fact. A row never names a person's own activity.
A client titles a row by its task, else by the thread when it holds that thread, else by the machine, and never
by `branch`.

### Shipped

Each shipped item is one merged pull request: `{task{id, title, url?}, pr{number, url, repo}, ref?, summary, mergedAt,
live}`. `pr` is always present: the pull request's number, its link and the repository as the `owner/name` display
string. `ref` is the task's tracker ref `{tracker, host, scope, key, url}`, present when the relay knows which issue
the pull request belongs to. A client names and links the item from these fields alone; it never joins Shipped to the
board. Shipped is not in the snapshot (see "Snapshot").

### Stuck

The stuck block has one item per task and owner. `rules` lists every reason that applies to it. It is never empty
and never repeats a rule. It is ordered most important first, in this fixed priority:

1. `dev_red`
2. `check_failed`
3. `deploy_failed`
4. `watched_job_down`
5. `unreviewed`
6. `claim_quiet`
7. `checks_queued`

A client shows the reasons in the order it receives them.

The block may carry `foldAfterSeconds`, the relay's cutoff. A client folds the items stuck for longer into one line
that opens in place. Without the field nothing folds. The relay holds no value of its own: its configuration key
`stuckFoldSeconds` (an integer from 1 to 31536000) sets it. The shipped relay configuration in the Hub's
template pack sets it to 604800 (seven days). An installation can replace the value or remove the key.
An item's `task` carries the task's `id`, so a client can place the item on a board.

An item has exactly one of `task` or `subject`. Neither is refused, and so is both. A `subject` is
`{ repo?, run?, job? }` and carries at least `repo` or `job`:

- `repo` is the `owner/name` display string. Nothing else identifies the repository.
- `run` names the CI run (`name`) and gives its `url`.
- `job` names a watched job (`name`) and may give its `url`. A watched job that belongs to no repository has
  only `job`.

The object is closed. Items without a task are one per subject and rule, and are never merged across
repositories.

## Errors

Every failure has one shape:

```json
{ "error": { "code": "…", "message": "…", "retryable": false, "details": { } } }
```

The codes are fixed: `malformed`, `search_query_too_long`, `secret_detected` (400); `unauthenticated`, `token_revoked`,
`bad_signature`, `signature_invalid`, `clock_skew`, `counter_reused` (401); `forbidden`, `network_identity_mismatch`, `feature_unavailable`, `not_offered` (403); `not_found` (404); `too_large` (413);
`rate_limited`, `capacity` (429); `unavailable` (503); `internal` (500). `429` and `503` carry `Retry-After`. `message` is for
people; clients act on `code` and `retryable` only. A write refused because a person's
[private memory copy](memory-copies.md#capacity) is full, because they are at the limit on
[orchestrator designation](#orchestrator-designations) records, or because a chat channel is full, is `capacity` with
status 409 and is not retryable.

**Body limit.** A request body over 1 MiB (1,048,576 bytes) is refused with 413 `too_large`. [Orchestrator]

**Ownership.** `POST /facts` whose `machine.environmentId` is not the environment the token's machine enrolled
is refused with 403 `forbidden`. [Orchestrator]

## Paging

List calls take `cursor` and `limit` (1–100, default 50) and return `items` plus `nextCursor` (null on the last
page). Cursors are opaque. Today's needs-you block holds at most 20 items, and its `nextCursor` continues in
`GET /needs`.

## Machines

`GET /machines` lists all own machines, named machines for viewers with `hub.machinesAll`, and all machines for those who also hold `relay.admin`. A
revoked machine is listed only to its owner and to holders of `relay.admin`, with `revokedAt` set, `connected` false and
`revocable` false; nobody else sees it. Live machines come first, newest heartbeat first; revoked machines follow,
most recently revoked first. `DELETE /machines/{machineId}` answers 404 `not_found` for a malformed id or an unknown or hidden
machine. A colleague who can see the machine receives 403 `forbidden`. Its owner and holders of `relay.admin` can revoke it. [Orchestrator]

## Orchestrator designations

A person has at most one main orchestrator per company and one project orchestrator per repository. The relay keeps
one record per person and `slot`: `main`, or `project-` and the 64 hex digits of the repository's project key. Each
record names the holder's `machineId`, `environmentId` and `threadId`, a random `revision`, and `previous`, the holder it
replaced. Only the caller's own records are listed or changed; there is no way to read a colleague's.

`PUT /orchestrators/{slot}?revision=<current>|absent` takes `{ "threadId": "…" }`, and optionally `"settle": true`,
which `previous` then repeats: the person chose to settle the thread this one replaces, and the machine that holds it
does so when it reads the record. The holder is always the calling
machine: a machine cannot name another machine as holder. `DELETE` takes the current `revision`. The condition is a
query parameter so the request signature covers it; the rules are those of [memory copies](memory-copies.md): 428
`revision_required` without it, 412 `revision_mismatch` when it does not match, 201 for a new record, and no tombstone
after a delete. A DELETE of an empty slot is 404 `not_found`. The record holds no title, path or project name.

A `PUT` that would exceed the relay's limit on a person's designation records answers 409 `capacity` and is not
retryable, the same status and code as a full [private memory copy](memory-copies.md#capacity). The Hub shows
the refusal, keeps the current holder and does not retry.

The relay does not know whether a machine still holds the thread. A Hub that reads a record whose holder is not
connected (see `GET /machines`) shows it as offline and never replaces it by itself. A relay that has not built these
routes answers 404 `not_found`; the Hub then keeps designations on the machine, as before.

## Repositories

`GET /repositories` is the company's repository list. Enterprise workspaces are made of the local projects whose
repository is on it. The Hub computes the same `projectKey` from each project's git remote and matches it against
the list; no path or remote is sent to the relay. `name` is the display string `owner/name`; `url` is an optional
https link to the repository page. Paged like `GET /needs`. [Orchestrator]

## Needs you

`GET /needs`, and Today's needs-you block, are ordered most urgent first: by class, then oldest first within a
class. [Orchestrator]

| Class | Means | Kinds |
|---|---|---|
| 1 | An agent is blocked on a question or approval from you | `thread_question`, `thread_approval`, `chat_ask` |
| 2 | Something waits on your review or decision | `pull_request`, `pr_approval`, `waiting_for_approver`, `promotion`, `review_question`, `health`, `chat_join_requests`, `approval_request` |
| 3 | You were mentioned, or an agent or persona wrote to you | `mention`, `agent_message`, `agent_question`, `agent_inbox` |
| 4 | A recommendation | `recommendation` |
| 5 | Any kind not listed above | `other` (the explicit catch-all), and any unknown kind |

`kind` is an open set. A client shows an unknown kind as a generic item and never fails on it.

### Chat items have neutral titles

An item with `chatRead` comes from chat. Its `title` holds no message text, and it has no `recommendation`.
Review and hand-off items have no `chatRead`, and the same holds for them: their `title` holds no review question,
goal or note text, and they have no `recommendation`:

| Kind | Title | The name in it |
|---|---|---|
| `mention` | `New message in #<channel>` | The channel's `name`, also for a mention in a thread |
| `agent_message` | `New direct message from <login>` | The author of the message in the DM: a person's `login`, or an agent's `handle` as `ChatAuthor` shows it (`owner/name`) |
| `chat_ask` | `Question from <agent>` | The asking agent's handle, as `ChatAuthor.handle` shows it (`owner/name`) |
| `review_request` | `Review requested by <agent>` | The asking agent's handle, as `ChatAuthor.handle` shows it (`owner/name`) |
| `handoff_offer` | `Hand-off offered by <login>` | The giver's `login` |
| `handoff_stalled` | `Hand-off waiting on <login>` | The `login` of the person whose write is next: the giver on `waiting_release`, the receiver on `waiting_take` |

An `agent_inbox` item counts waiting deliveries. Its title may name the agent, and holds no message text.

**Why:** `GET /needs` takes no `asHandle`. A relay reads it as the person, so it cannot apply an agent's read rules.
Text in a title reached an agent even from a DM that the agent may not read. A title is also all that a client
without the Hub's agent rules can safely pass on. The same title is in Today's needs-you block, the `needs`
snapshot file and the `mention` event.

To show the text, a client reads it through the chat reads that `chatRead` points to. There the scope and `asHandle`
rules apply. A `chat_ask` item also keeps its required `ask`, so that the person can answer from Needs. `ask` is chat
text too (question, choices, context): a client shows it to the person and never passes it, or any part of it, to an
agent.

A review or hand-off item keeps the text a person needs in its own field, under the same rule:

- `review_request`: `ask`, the waiting review ask. Its `question` is the review question.
- `handoff_offer` and `handoff_stalled`: `goal`, the first 300 characters of the hand-off note's goal.

Both fields are optional. Without them a client shows the title alone, and reads the rest with the ask and
hand-off reads (`askId`, `handoffId`).

Error `code` is an open set too. A client treats an unknown error code by its HTTP status.

## Snapshot

`GET /snapshot/head` and `GET /snapshot/files/{sha256}` give the same facts as `GET /needs`,
`GET /today` (working, stuck, health), `GET /machines` and `GET /repositories`, packed as files a client can cache
forever. Those files carry nothing those calls do not already return to the same caller. The files the table below marks
as snapshot only (the boards and the map) have no live call.

- **Per person.** The head belongs to the caller's person. Every machine of one person gets the same head. Files are
  stored once by hash, so two people with identical bytes share one stored file. A file is readable only while one
  of the caller's retained heads names it. Knowing a hash grants nothing.
- **Shape.** The head is `{generatedAt, files}`. `files` maps `needs`, optional `health`, `work`, `machines` and,
  when the relay serves `GET /repositories`, `repositories` to `sha256:<hex>`. The path of a file uses the bare hex.
  The head key decides the schema of the file: `needs` is `SnapshotNeeds`, `health` is `HealthBlock`, `work` is
  `SnapshotWork` (working and stuck; shipped is left out, because it is relative to the last visit),
  `machines` is `SnapshotMachines`, `repositories` is `SnapshotRepositories`, `boards` is `SnapshotBoards`, each
  `board.<id>` is `SnapshotBoard`, and `map`, `feed` and `graveyard` are `SnapshotMap`, `FeedPage` and `GraveyardPage`, and the Team keys are `team`, `team.people`, `team.room.<board>` and `team.hallway` (see Team). A client ignores keys under `files` it does not know.
- **Immutable.** A file never changes, and its body hashes to its name. A changed fact produces a new file and a new
  head. The relay stores a file before it publishes a head that names it, so a client that reads a head can always
  fetch its files.
- **Caching.** The head carries `ETag: "sha256:<hex>"` (the hash of its exact bytes) and
  `Cache-Control: private, no-cache`; `If-None-Match` with a matching tag gets 304 with no body. `generatedAt`
  changes only with the head, which is why 304 can fire. A file is `private, max-age=31536000, immutable`.
- **404 for everything else.** A malformed, unknown, expired or someone else's hash all get the same 404
  `not_found`, never 400. On 404 the client refetches the head once.
- **Retention.** A file stays readable while it is named by one of the caller's last 16 heads, or by a head that was
  replaced less than 10 minutes ago. After that it answers 404, and the client refetches the head.
- **Freshness.** A served head is current. The relay re-checks time-dependent facts (a machine is connected only
  while heard within 90 seconds) at least every 30 seconds, and answers 503 rather than serve a stale head. A broken
  source shows in the file's `state` and `notMeasured`, as on Today.
- **Change notice.** The facts response carries `snapshotEtag`, the head's `ETag` unquoted, absent until the person
  has a head. A Hub refetches the head with `If-None-Match` when that value changes, and after `needs.changed`,
  `capabilities.changed` or `reset`. Rebuilds may be debounced, so a heartbeat's own response can carry the
  previous value; the next one carries the new one. There is no `snapshot.changed` event: working items change on
  every heartbeat, so one event per head change would push `needs.changed` and `mention` out of the replay window
  of `GET /events`.
- **Discovery.** An enrolled caller's capabilities carry `snapshot {version, head}` when the relay serves snapshots.
- Shipped is fetched separately with the device’s optional `since` filter.
- **Removal.** A person removed from staff, or a revoked machine, is refused as on every other call. A removed
  person's heads are dropped at once.

What the files hold, and who sees what, is the same as the live calls:

| File | Same content as | Varies by |
|---|---|---|
| needs | `Today.needsYou` for the caller | person |
| health | `Today.health` for the caller | role |
| work | `Today.working` and `Today.stuck` for the caller | role, in practice |
| machines | Live machines shared with their name | person (revocation permission) |
| repositories | `GET /repositories` | board and repository scope |
| boards | none (snapshot only) | board and repository scope |
| `board.<id>` | none (snapshot only) | board and repository scope |
| map | none (snapshot only) | board and repository scope |
| maps, `map.<id>` | none (snapshot only) | board and repository scope |
| feed | `GET /feed` | board and repository scope |
| graveyard | `GET /graveyard` | board and repository scope |
| team files | Team paging calls | people and board scope, hub.team |

"No titles" means no title, text or path that a Hub reported (a heartbeat never carries them). The tracker titles that
`GET /needs` and `GET /today` already return to staff stay in the needs and work files.

## Board and leases

A relay that serves boards advertises the section `{kind:"board", version:2, flags:["leases", "boards"]}`
(plus the flag `checked` when it applies the sign-off rule below). A Hub does not read a board unless capabilities
carry the section. Boards are snapshot-only: the relay computes them, the Hub draws them. The flag `leases` also means
the relay parses the lease protocol below. The flag `boards` means the snapshot head names the `boards` index and one
`board.<id>` file per board. The flag `status_columns` enables project metadata and project write actions in either column mode.

**Several boards.** A company can have more than one board, for example one per team. The relay's config lists them;
the Hub never discovers them. The head names:

- `boards`: the index, `SnapshotBoards` = `{boards[{id, title, mode, source{kind, url?}, counts{<columnId>: n}}]}`,
  in display order, at most 50. The list is data, not capabilities, so it can change without a deploy.
- `board.<id>`: one `SnapshotBoard` per index entry, with its own 1,000-card cap. One file per board means a change on
  one board does not re-send the others.

`mode` and `source.kind` are open tokens. Known today: mode `dev` (the five columns below, with leases) and source
`filter` (repositories and labels from the relay's config). A client draws an unknown mode as plain columns.
`counts` are cards per column id after every column rule, so a client can show a board's size without reading its
file. A task id is relay-wide: a task on two boards is the same task, and its lease is the same lease.

A relay only reads. Every take, release and hand-off write comes from the Hub on the person's own login (see "Lease
protocol"). The relay has no write endpoint for them.

**Project sources.** Valid source and mode pairs are `filter/dev`, `project/dev`, and `project/status`.
The GitHub reader uses Projects read access. It only reads configured projects. Before publishing a head or file,
the relay checks the viewer's access to the project, then to each item's repository. Repository grants for cards
and conversion targets use the project tracker host and repository path. The key is `sha256:` plus the SHA-256
hex digest of the lowercased `host/owner/repository`. A draft needs project access only. Its reference identifies
the visible project and item, with a project link or item URN. Its `prs` array is empty, it carries no PR checks,
and it contributes no items to Today's Shipped block. Publish the conversion target only if the viewer can see
its repository on that host. Build counts from those same visible cards. A viewer who loses access cannot fetch
a previously scoped file by hash. Search uses the same viewer-scoped cards. Team room sessions and counts use
the same card scope. Presence events include a seat only for viewers with access to its board. Without
`status_columns`, clients draw the board as plain columns.

A project board file adds `project {id, host, statusFieldId?, statusOptions[], conversionTarget?,
takeStatus?, releaseStatus?}`. The options are ordered `{id, title, optionId?}` values. `id` is a board column
token. `optionId` is the tracker's own option ID. A status board uses those options as columns. If there are
unassigned items, the relay can append `no_status` without an option ID. A development board keeps its five columns
and includes the tracker status as card metadata. A mapping names a writable option's `id` and requires
`statusFieldId`. Each mapping is optional and defaults to off.

A project's card adds `projectItem {id, draftId?, status?, assignee?, dueDate?}`. The ID is the stable tracker
project item ID. A draft has `kind: draft` and includes its draft ID. Its task reference points to the project
until conversion. Conversion leaves the item in the project and the relay preserves its task ID. The resulting
card carries the issue reference and drops `draftId`. The adapter publishes a single canonical project assignee
and an optional calendar date in `YYYY-MM-DD` format.

`conversionTarget {repository, repositoryId}` names the repository and its tracker ID. On confirmation, the Hub
converts the item in place with the selected machine's signed-in tracker account. A retry resolves the same item
to the existing issue before trying to take it. Claims and releases use the existing lease path. After a successful
mapped lease change, the Hub writes the project status on the same machine and account. A failed write leaves the
lease change in place. The machine saves the pending status update and offers a status-only retry while the
same lease generation and mapping still apply. The machine orders status writes with lease changes for the
same issue and checks the current lease again after a write. If the read confirms a newer lease generation, the
machine applies that generation's mapped status. Until the machine can verify the write against the lease
generation, it retains a reconciliation record for the item. On the next successful read, Retry uses the current
lease generation and status mapping. Retry rechecks both and writes only the project status.
The tracker account needs project write access for draft conversion and mapped status writes, and the normal
repository permissions for taking or releasing an issue.

**The file.** `SnapshotBoard` is `{state, notMeasured, columns[], cards[]}`. At most 51 columns.

- On a `dev` board, `columns` are the relay's five, each `{id, title}`: `free` (Free), `taken` (Taken), `validating` (Validating),
  `stuck` (Stuck), `shipped` (Shipped). Ids are open strings.
- A card is `{task, kind, column, status, statusWhy, lease?, lastRelease?, assignees[], prs[], restsOn[taskId]}`. Objects in the file are closed, so
  an unknown field is a relay defect and a conformance failure.
- `kind` is an open token: `issue`, `pull_request` or `draft` (an item that belongs to no repository yet). A client
  shows an unknown kind like `issue`.
- `task` is `{id, title, ref{tracker, host, scope, key, url}, openedAt, closedAt}`. `openedAt` is when the tracker
  issue was opened. `closedAt` is when it was closed, or null while it is open. Every task in the protocol has this
  shape: board cards, map items, `GET /tasks/{id}`, feed and graveyard entries.
- `prs` lists every pull request linked to the task, oldest first, each `{number, url, state, checks?{state}, baseBranch, approvals, canApprove, youCanApprove}`. It is
  an array, empty when none is linked. `state` is an open string, known values `open`, `merged`, `closed`. `checks` is
  the state of the required checks on that pull request's head (known values `passing`, `failing`, `pending`), present
  when the relay has read them. There is no card-level `pr` or `checks`.
- `lease` is `{holder{id, login}, state, since, lastSignalAt, staleAt, expiresAt}`. A relay that cannot read claims
  says so in the board's `state` and `notMeasured`, never as a lease state.
- `assignees` is `[{id, login}]`: everyone the tracker names as assigned, in the tracker's order, and empty when
  nobody is. It is always present. An assignee is not a lease (see "Lease protocol"), so a card can have
  assignees and no `lease`. The same field is on `GET /tasks/{taskId}`.
- **Free and Taken.** Taken = has a lease or an assignee. Free = no assignee and no lease. Validating, Stuck and
  Shipped come first: the rule only chooses between Free and Taken for a task that is in none of them. So a
  card assigned without a claim is in Taken with no lease chip; the Hub shows it as assigned but not claimed.
- `lastRelease` is `{by{id, login}, at, reason, freeToContinue, reasonText?, note?}`: the latest counted release,
  present only while nobody holds a standing claim, and absent as soon as one stands (see "Lease protocol"). The same object is on `GET /tasks/{taskId}`.
- The "agent at work" ring is not in the file. The Hub derives it from the `work` file, joined by task id.

**Status.** `status` is an open string; a client accepts values it does not know. One vocabulary serves the board,
and later the map and the feed. `statusWhy` is one plain sentence for hover and for the Task tab. The relay picks the
first matching row:

| Mark | `status` | Word | First match wins |
|---|---|---|---|
| † | `ruled_dead` | ruled dead | Issue closed as "not planned" |
| ● | `checked` | checked | `checked` label that passes the sign-off rule (see "Checked") |
| ✕ | `sent_back` | sent back | Issue reopened after a linked PR merged; review "changes requested" on an open linked PR; every linked PR closed unmerged (at least one, none open, none merged) |
| ◆ | `needs_you` | needs you | `needs:<person>` or `blocked` label; any open linked PR with failing required checks; lease conflict |
| ⊘ | `blocked` | blocked | A rests-on task that is `needs_you`, `sent_back`, `ruled_dead` or `blocked` |
| ◐ | `built` | built, unchecked | Any linked PR merged, or issue closed as completed |
| ○ | `planned` | planned | Open, none of the above |

The rule for "checked" is under "Checked", below.

`needs_you` means the task itself needs a person: a label, failing checks or a lease conflict. `blocked` means the task
waits on a dependency and nobody can act on it directly. A tracker label named `blocked` is a person flagging the task,
so it gives `needs_you`, not `blocked`. A client shows `blocked` as "Blocked by <title>", or "Blocked" where space is
short, and its mark is ⊘.

**Lease state.** `state` is an open string; known values `active`, `stale`, `expired`, `paused`, `conflict`,
`incomplete`. Time runs from `lastSignalAt`, the latest heartbeat, push or comment:

- `staleAt` is `lastSignalAt` plus `params.staleSeconds` (default 6 hours). After it the lease is `stale` and the card is in Stuck.
- `expiresAt` is `lastSignalAt` plus `params.expirySeconds` (default 24 hours). After it the lease is `expired`.
- An expired lease stays in Stuck. It is never shown as Free while the tracker still names the assignee, because
  only a release on the tracker frees the task.
- `paused` and `conflict` (two holders claim one task) come from the claims, not from time.
- `incomplete` comes from the lease protocol: the tracker's assignee and `claimed` label disagree with the claim
  comments for longer than the settle window. A plain assignee with no claim comment and no label is not a lease. A take or release stopped half way, and the Hub offers Finish and
  Withdraw. `conflict` and `incomplete` are never aged into `stale` or `expired`.

## Lease protocol

A take or a release is a comment on the tracker issue plus an assignee and label change, all written by the Hub on
the person's own login on that tracker. Line 1 of the comment is the machine format; there is no hidden marker and no local
journal. The relay derives everything from the issue's comments, assignees and labels.

**Comments.** Only line 1 counts. The line is trimmed of spaces first. The separator is ` · ` (a middle dot with a
space on each side).

**Matching rules.** The line prefixes `claim:` and `release:` are exact and lower case: `Claim:` and `Release: done`
are not protocol lines. A reason is a lower-case token too: `DONE` is not a token, and reads as `other`. Two things
match without regard to case: the `free to continue` suffix (`Free To Continue` counts), and logins (`Ada-Example`
and `ada-example` are the same person, for the claim line against the comment's author, for assignees, for holders of `leases.releaseOthers`
and for the holder).

| Line 1 | Meaning |
|---|---|
| `claim: <login>/<agent>` | A take. `<login>` must be the comment's author, or the line is ignored. `<agent>` names what took it: a tool such as `hub`, or the Hub machine it was taken on, such as `dev-server`. The relay does not interpret it. It must match `[A-Za-z0-9._-]{1,64}`, so it may not contain `#` or a space. An old `persona#n` claim has a `#` in it and does not count: the line is ignored. `claim: <login>` alone is also read. |
| `release: <reason>[ · <text>][ · free to continue]` | A release. The rest of the comment is the note. |
| `release: lost_claim[ · <text>]`, `release: take_failed[ · <text>]` | A withdrawal by the Hub. Never a release. |

A reason is an open token: a lower-case letter, then up to 31 lower-case letters, digits or `_` (the shape of every
open token in this contract). When the text before the first separator is a token, it is the reason as written, and
the text after the separator is `reasonText`. Anything else on line 1 reads as `other`, with the raw text after
`release:` in `reasonText`. The fold does not check a token against a list. The company's list of the reasons it offers, each with a label
and whether `free to continue` is on by default, is `release.reasons` in the workflow document (see "Capabilities");
the Hub and plugins write only tokens on that list, or `other` with text. A relay shows the list's label for a
token exactly as the list gives it, capitals included ("QA rejected" stays "QA rejected"), and the token itself when the list does not name it. The shipped default list is `done`, `blocked`,
`handing_over`, `out_of_usage`, `wrong_approach`, `duplicate` and `deprioritised`. `reasonText` is cut to 200 characters on read. The
note is everything after line 1, cut to 2 KB (2,048 UTF-8 bytes) on read. Both are plain text: a client shows them
as written and renders no markup. The Hub refuses to write a longer note or text.

A full release comment:

```
release: out_of_usage · free to continue
**Goal:** Limit invites per guild.
**Done:** Counter and tests.
**Next:** Return 429 from the invite route.
Follow-ups: #51, #52
```

More valid line 1 examples: `release: done`, `release: other · not needed after the redesign`,
`release: blocked · waiting on #12 · free to continue`, `claim: ada-example/hub`. Lines that are not protocol lines:
`Release: done` (capital R), `claim: bob-example/hub` written by ada-example (not the author), `claim:` (no login).
`release: DONE` and `release: gone on holiday` are releases with reason `other`. `release: vacation` is a release with
reason `vacation`.

**Labels.** `claimed` is on the issue while it is held. The relay reads `claimed`. Release adds `paused` to linked open draft pull requests. The next Take removes it from linked open pull requests.

**Edited comments do not count.** On a tracker such as GitHub, anyone with write access can edit another person's
comment, so an edited `claim:` could be turned into a `release: done`. A `claim:` or `release:` comment whose edit
time is later than its creation time is ignored by the fold, as if it were not a protocol line: it starts no claim, ends none and
counts as no release or withdrawal. The author must post a new comment. A comment that is not a protocol line is not
affected. The Hub never edits its own protocol comments (see "How the Hub writes").

**The fold.** Comments are read in order of `created_at`, then comment id. Comment ids are compared as numbers when both
are digits, otherwise as strings. On GitHub the comment id is the numeric REST id (`databaseId`, the number in
`#issuecomment-<id>`), never the GraphQL node id.

1. A claim stands from its comment until its author withdraws it or a counted release ends it. A person with a
   standing claim who claims again changes nothing.
2. The holder is the earliest standing claim. More than one standing claim is `conflict`: the earliest claim wins,
   and every later claimant is in conflict until they withdraw.
3. A `release:` counts when the holder writes it or when someone with `leases.releaseOthers` writes it about
   someone else's lease. It ends the holder's claim, and the next standing claim, if any, becomes the holder.
4. A `release:` by any other claimant, and `lost_claim` or `take_failed` by any claimant, withdraws only that
   author's claim. The system reasons are never accepted as a release reason from a comment, so they never set
   `lastRelease` and never make a feed entry.
5. Ignore releases by someone who holds neither the lease nor `leases.releaseOthers`.
6. An extra assignee next to a consistent standing claim does not make the lease incomplete. For example, a conflict
   loser who withdraws with `lost_claim` but is still assigned leaves the winner's lease `active`, as long as the
   winner is assigned and `claimed` is on (fixture `loser-withdrawn-still-assigned-active`).

**Settle window: 60 seconds.** A standing holder should be assigned and the issue should carry `claimed`. When no
claim stands, nobody should be assigned and `claimed` should be off. `incomplete` means the protocol is plainly in
use and its parts disagree for longer than 60 seconds. There are exactly three cases:

- a standing claim comment without the assignee or the `claimed` label;
- the `claimed` label with no standing claim;
- a counted release (or a withdrawal) while the ended claimant is still assigned.

Time runs from the claim, or, with no standing claim, from the last protocol comment. Inside the window the relay
shows the claim as `active`, or the release as done, because the Hub writes the comment first and the assignee a
moment later. An `incomplete` lease with no standing claim is held by the released holder when they are still
assigned or `claimed` is still on; otherwise by the ended claimant who is still assigned, or by the first assignee
when only the label is left. Its `since` in the fold is the claim time of the released holder, and only when that holder is the one shown. In every other case (the ended claimant or the first assignee, or a leftover `claimed` label) the fold gives null, because no claim comment backs it. The fold never reads assignment or issue times. A card still needs a timestamp in `BoardLease.since`, and the fold does not say which one a relay should use then. When the fold gives no time, a relay uses the latest assignment time of the shown holder, otherwise the issue's opened time. A
`claimed` label with nobody named anywhere (no assignee, no release) has no holder to show, so it makes no lease.

**A plain assignee is not a lease.** Many issues are assigned outside the protocol. An assignee with no standing
claim, no `claimed` label and no release or withdrawal for that person is not an `incomplete` lease: the card has no
`lease` and shows no lease chip, and it is Free for lease purposes (anyone may take it). The board column still
follows the assignee as usual, so the card is in Taken (see "Free and Taken"). When someone takes it, the Hub's claim
comment starts a lease and the Hub leaves the existing assignees as they are, adding the taker.

**lastRelease.** The latest counted release, present only while nobody holds a standing claim. It is not "the
current or last epoch": the moment any claim stands, `lastRelease` is null, and it comes back when that claim ends
by a counted release (a new, later one) or is withdrawn (the earlier one). A withdrawal is never a release, so a
later `lost_claim` or `take_failed` by another claimant does not replace or hide the earlier release. For example,
in the fixture `withdrawn-take-keeps-release`, Ada releases with `free to continue`, Bob takes and then withdraws
with `take_failed`, and `lastRelease` is still Ada's, with `freeToContinue` true. `freeToContinue` is true only when
line 1 of that release says free to continue **and** nobody is assigned now. It survives a later withdrawal, but
not an assignee: once someone is assigned, it reads false.

**Feed.** Every counted release is a `released` entry with the release's author, `reason` and `freeToContinue` as
written, and `reasonText` and `note` when present. Withdrawals make no entry.

**Shared fold fixtures.** `fixtures/lease-fold/*.json` are cases of `{name, description, input{comments[{id, author,
createdAt, updatedAt?, body}], assignees, labels, founders, now}, expected{lease, lastRelease, releases}}`. `founders` lists
the logins that hold `leases.releaseOthers`. `lease` is
`{holder, state, since, claimants}` (logins; `since` is null when no claim comment backs it) or null for free.
A comment without `updatedAt` was never edited: it equals `createdAt`. `releases` lists every counted release in order, `{by, holder, at, reason, freeToContinue, reasonText?, note?}`,
with `freeToContinue` as written. Every reader of the protocol runs all of them: the Hub
(`packages/contracts/src/leaseProtocol.ts`, run by the fake relay's tests) and the Go relay. Time-based states
(`stale`, `expired`) are applied after the fold and are not in the fixtures.

### Optional lease takeover

A signed board section with `lease_takeover` in its flags supplies `params.leaseTakeover`. Its
`objectionSeconds` counts elapsed seconds. Its optional `agent` clock gives `heartbeatSeconds`,
`staleSeconds` and `expirySeconds`. Its optional `person` clock gives `staleDays`, `expiryDays`, ISO
`weekdays` (Monday is 1) and an IANA `timeZone`. Clock values are positive whole numbers, expiry
exceeds stale, and a missing pair disables ageing. A working day ends at the signal's local wall time
on the next configured working date. Across a clock change, use the earlier instant for repeated
times and move forward by the gap for skipped times. All readers use the same effective policy.
For tracker-backed claims, `lease_takeover` requires `lease_takeover_history`. Keep the history
flag and its endpoint available to task readers after disabling new takeovers. Keep new takeovers
off until every reader passes the shared fold fixtures.

A person claim uses `person` or `person-<machine>` as its suffix on a takeover-enabled board.
A bare claim or the suffix `hub` also reads as a person claim. The agent tool and sandbox suffixes
continue to identify agent claims. A suffix that could be either an old machine label or a custom
provider has no clock until a recognized claim is written. A person clock starts at the
claim or their latest tracker comment. Agent clocks use elapsed time and the relay's heartbeat
facts. A heartbeat is never an objection to a takeover.

A relay that accepts takeovers of agent claims adds `lease_takeover_agent` to the board flags; the Hub offers
them only then. Such a relay accepts a notice on an agent claim only when the claim is stale or expired by
tracker signals and heartbeats together. Readers cannot replay heartbeats, so the fold checks an attested notice
against the agent clock using tracker signals alone and relies on the attestation for the rest.

The requester posts an unedited tracker comment on their own login. Its first line is
`takeover: <login>/person` and its second line is `Takeover request: <uuid>`. The Hub then calls
the signed `POST /relay/v1/leases/takeover` with `{ref: {tracker, host, scope, key}, requestId}`.

Agent decision, pending approval. The relay attests to the exact tracker comment in its own
history. This preserves the requester's authorship and lets readers verify authorization
without evaluating the requester's current grants.

The relay resolves the task and finds the request ID among unedited notice comments by the
enrolled caller. The login on line one must match that caller. At acceptance the relay checks
the caller's tracker rights to comment, label and assign, plus the relay's `leases.takeover`
grant. It accepts a request only for a consistent, stale or expired sole claim held by
someone else, with no pending notice: a person claim, or an agent claim as described above. It serializes acceptance per task and stores one immutable
record for the tracker comment. Retrying an accepted request returns the same record.

The record contains `commentId` (the same protocol ID used for ordering), `acceptedAt`,
`policy` (the effective lease clock policy at acceptance) and `deadline` (`acceptedAt` plus
the policy's `objectionSeconds`). The same endpoint with `requestId` omitted returns the
task's accepted records to an enrolled reader with access to the task. An empty array confirms
that the task has no attestations. The Hub reads history when the relay advertises it, including
when the tracker snapshot has no notice. If a record names a comment missing from the snapshot,
the Hub re-reads the tracker once. Unavailable history or a record still missing its comment
fails the read and blocks holder-dependent writes.

The fold joins the records to unedited tracker comments by comment ID within the task. It
ignores a notice without a matching relay record. It replays accepted notices at `acceptedAt`
using the bound policy and deadline. Present-day policy only ages the current claim. Tracker
comments and notice acceptances are ordered by their effective timestamp, then comment ID.
Without a takeover policy or attested notices, ordinary claims and releases keep that order
even when a tracker timestamp is ahead of the reader's clock.

| State | Input | Result |
| --- | --- | --- |
| Standing claim | Attested, eligible notice | Show the requester and deadline in the lease's optional `takeover`. |
| Pending | Holder comment, withdrawal or release before the deadline | End the request and apply the comment normally. |
| Pending | Another takeover notice | Keep the first notice. |
| Pending | Deadline reached | Start one claim for the requester at the deadline, replacing any ordinary claim they posted in the window. Then read any comments at that instant. |
| Any | Reader restarts or policy changes | Read the attested history and replay the recorded deadline. |

The takeover ends the incumbent's claim without writing a release or changing tracker
assignments or labels. The new claim stands on the attested notice. A board with the takeover
policy or an attested takeover history ignores releases that attempt to end another person's claim.

The three transitions produce feed entries and lines in the linked task thread
(`takeover_notice`, `takeover_objection`, `takeover_completed`). The feed and thread use the task,
notice comment ID and event type to publish each occurrence once.

### How the Hub writes

Not part of the relay contract; it explains the states a relay sees. The Hub's `LeaseService`
(`apps/server/src/banneret/lease/LeaseService.ts`) writes through the issue and pull request APIs of the task's tracker, using the machine's own login there. It keeps one operation
per task in memory and nothing on disk; every step reads the issue again before it writes.

- **Comments are only created.** The Hub never edits or deletes a protocol comment it wrote, and its
  `LeaseService` has no call that does. Because the fold ignores an edited comment, an edit would only erase the
  record. It reads each comment's `updatedAt` from the tracker and passes it to the fold.
- **Take:** read and fold, and stop unless the task is free and the person may comment, label and assign. Comment
  `claim: <login>/<agent>`. Assign the person and add `claimed` in one update, up to three tries; if all fail,
  comment `release: take_failed`. Wait 10 seconds, read again: the earliest claim wins and removes `paused` from open pull requests. The loser comments `release: lost_claim · @<winner>` and unassigns only
  themself; `claimed` stays.
- **Release:** read and fold, and stop unless the person holds it. Comment the release first, since the reason is
  the record. Then unassign the person, remove `claimed` unless another claim stands, and add `paused` to open draft pull requests. A retry finds its own release comment and posts no second one.
- **Finish** re-runs the steps after the comment. **Withdraw** comments `take_failed` (or `lost_claim` for a loser)
  and unassigns.

| From | Event | To |
|---|---|---|
| free | take refused by the pre-read (held, no permission, wrong account) | free; nothing written |
| free | claim comment fails | free; nothing written |
| free | claim posted | taking (in memory) |
| taking | assign and label fail three times, `take_failed` posted | free |
| taking | ... and `take_failed` fails too, or the Hub stops | incomplete after 60 s |
| taking | read-back: my claim is earliest | taken |
| taking | read-back: an earlier claim, `lost_claim` posted, unassigned | free for me |
| taking | ... and the withdrawal fails | conflict, until Withdraw |
| taken | release comment posted, then unassign and unlabel | free, `lastRelease` set |
| taken | a step after the release comment fails, or the Hub stops | incomplete after 60 s |
| incomplete | Finish | taken or free |
| incomplete | Withdraw | free |

### Which machine writes

The page defaults to its own machine. The picker offers connected machines where the same company relay knows the same person. Each machine checks enrolment, its login on the task's tracker and permission to comment, label and assign before writing. It addresses the issue by host, repository and number. No project is needed to claim or release. A browser remembers the machine selected for this task until reload.

A second operation on a task while one runs is refused as busy. After a restart nothing is remembered: every task
is what the tracker says, folded as above.

**Heartbeat from facts.** An activity fact refreshes a lease only when **all** of these hold:

- the machine that sent it belongs to the **lease holder**. A coworker's agent on the same task or branch never
  refreshes someone else's claim, because that would hide the `stale` (6 h) and `expired` (24 h) rules. This mirrors
  GitHub activity, where only the holder's own pushes and comments count;
- its session is **running**: `processRunning` is true, or `state` is not `stopped`. A fact whose `state` is
  `stopped` with `processRunning` false (a failed, interrupted or cancelled run) is not a heartbeat;
- it matches the task: by `taskId` when the activity carries one, otherwise by `branch` and `projectKey`.

A match sets `lastSignalAt` to the receipt time, which returns a `stale` or `expired` lease to `active`. A fact that
fails any of the three changes nothing. The `taskId` is an opaque id the Hub takes from the thread's linked issue.

## Map and the stage plan

A relay that has a stage plan advertises the section `{kind:"map", flags:["rests_on"]}` and
names the `map` file in the snapshot head. A Hub does not read the map unless capabilities carry
the section. Like the board, the map is snapshot-only: the relay computes it and the Hub draws it.

**When it is advertised.**

- No stage plan configured: the section and the head key are omitted. A tracker without a plan keeps its board.
- Configured and valid: the section is present and `map.state` is `ok`.
- Configured but unreadable or invalid: the section is present, `state` is `not_measured`, and `notMeasured` says why,
  with `reason` `unreachable` (the file could not be read) or `malformed` (it broke a rule below) and a one-sentence
  `detail` naming the rule. `stages` and `items` are empty. The Hub never shows a broken plan as an empty one.

### Several build maps

A relay that supports several plans adds `multi_map` to the `map` section's flags. With this flag, the
snapshot head names `maps` and one `map.<id>` per indexed plan, including a file for each broken plan.
It does not name `map`. `maps` is an object with a `maps` array of `{id, title, location}` in configured
order. It can be empty, which tells the Hub to show setup help. The files are read through the
same snapshot head and file endpoints as the single map.

Configure `stagePlans` as an ordered list of up to 50 entries. Each uses a stable, unique id of 1–64
ASCII letters, digits, underscores or hyphens and a title of 1–200 characters. Use one of these locations:

- `{source: "knowledge", repo, path}` reads a path in any repository the relay can read.
- `{source: "file", path}` reads an absolute local path.

The path is 1–2,048 characters and the repository name is 1–200 characters. Apply the same visibility
rule to each index entry and its `map.<id>` file. A company member with access to all boards and no
repository restriction sees every plan, including local files. Other callers see repository-backed
plans only. A caller with access to all boards and explicit repository grants sees plans from those
repositories. For other scoped callers, a repository is visible when it has a task the caller can
read. Apply task scope to items and dependencies within visible plans. Clients use the location as
data and do not read it directly.

A local `restsOn` reference names an item in the current plan. A qualified reference
`planId:itemId` names an item in another plan. An exact local item id takes precedence, including
an id containing a colon. Split other qualified references at the first colon. In the snapshot, emit
local links as item ids and links to other plans as qualified references.

Validate the graph across all plans before computing statuses. An unknown plan or item makes the plan
that references it `malformed` and the diagnostic names the link. A cycle makes every plan with an
item in the cycle `malformed`. Other plans can still be read. When a plan depends on a configured
plan whose graph could not be used, its map is `partial` with a `stage_plan` diagnostic. A failed
tracker read also makes the affected map `partial`, with a `tracker_issues` diagnostic. Partial
maps keep their available items. Omit links to items outside the viewer's scope, and keep diagnostics
within that scope. Apply blocking dependencies first across the measured graph using the same task
read for each board and map. See [the plan index example](examples/snapshot-maps.json) and
[the second plan's file](examples/stage-plan-reports.json).

**The file.** `SnapshotMap` is `{state, notMeasured, stages[{id, title, order}], items[{id, stageId, title, status,
statusWhy, task?{id, title, ref, openedAt, closedAt}, restsOn[itemId], blockedBy[itemId]}], counters{byStatus{<status>:
n}, byStage{<stageId>: {<status>: n}}}}`. Objects are closed, like the board's.

- `stages` are in ascending `order`, ties in plan order. `items` are grouped by stage in that order, and keep plan
  order within a stage.
- `task` is present whenever the item's plan has a `task` ref, and absent only when it has none. It is always
  `{id, title, ref, openedAt, closedAt}`. When the board holds a card whose `ref` has the same `tracker`, `host`, `scope` and `key`, `task` is that card's task. When it holds none (the issue is closed, say, or not on the
  board), the relay builds `task` from the plan ref and its own read of the issue: `id` is the relay's opaque task id
  for that ref, `title` is the issue title (the plan item's title if the issue cannot be read), and `ref` is
  `{tracker, host, scope, key, url}`, and `openedAt` and `closedAt` come from that same read of the issue (the issue's
  open and close times; `closedAt` null while it is open). `GET /tasks/{id}` may answer 404 for such a task. The client
  then shows the map item's status and the issue by `ref`.
- `restsOn` lists **item** ids, copied from the plan.
- `blockedBy` lists the item's **direct** blockers: its own `restsOn` entries whose final status is `needs_you`,
  `sent_back`, `ruled_dead` or `blocked`, in `restsOn` order, without repeats. It is always present, and empty when
  nothing blocks the item. It never names a blocker further down the chain.
- `counters` count every item once by its final status. `byStage` has an entry for every stage, empty when the stage
  has no items.

**Status.** The vocabulary is the board's (see "Board and leases"): `ruled_dead`, `checked`, `sent_back`, `needs_you`,
`blocked`, `built`, `planned`, and the same first-match order.

1. **Own status.** An item whose task has a board card takes that card's computed status and `statusWhy`, with one
   exception: a card that is `blocked` (by the board's task-level rests-on row) gives the status it would have without
   that row, `built` or `planned`, because the map applies its own `restsOn` instead. An item whose task has no card
   takes its status from the issue: closed as completed is `built`, closed as not planned is `ruled_dead`, open is
   `planned`. An item without a `task` is `planned`. So the board and the map can disagree about one task: each says
   what blocks it in its own graph.
2. **Blockers.** A status is blocking when it is `needs_you`, `sent_back`, `ruled_dead` or `blocked`. `blockedBy` is
   the item's `restsOn` entries whose final status is blocking. It is computed whatever the item's own status is.
3. **Blocked.** An item whose own status is `built` or `planned` and whose `blockedBy` is not empty is `blocked`, with
   a `statusWhy` that names the first entry of `blockedBy`, for example `Blocked by "Profile blocks", which needs you.`
   Items with a higher own status (`ruled_dead`, `checked`, `sent_back`, `needs_you`) keep it, and still list their
   `blockedBy`.
4. **Propagation.** The rule is applied dependencies first, so a `blocked` item blocks its own dependants in turn.
   A dependant lists the `blocked` item it rests on, never the root cause: if C rests on B and B rests on A, which
   needs you, then B is `blocked` with `blockedBy` `[A]` and C is `blocked` with `blockedBy` `[B]`.
5. `needs_you` on the map comes only from the item's own task, never from a dependency.
6. `counters` count `blocked` like any other status.

## Stage plan file

The relay builds each map from a machine-readable **stage plan** file. The format is public. `stage-plan.schema.json` (JSON Schema 2020-12) is the structure, and
`examples/stage-plan.json` is an example. Where the relay finds the file is the relay's configuration: a repository path
read through its knowledge adapter, or a local file.

```json
{
  "version": 1,
  "generatedAt": "2026-11-26T09:00:00Z",
  "source": "example-org/build-spec at 4f2a9c1",
  "stages": [{ "id": "s1", "title": "Foundations", "order": 10 }],
  "items": [
    {
      "id": "sign-in",
      "stageId": "s1",
      "title": "Sign-in page",
      "restsOn": [],
      "task": { "tracker": "github", "host": "github.com", "scope": "example-org/example-app", "key": "39" }
    }
  ]
}
```

- `version` is `1`. A relay refuses a version it does not know.
- `generatedAt` is a timestamp. `source` is optional plain text saying where the file came from.
- `stages[]` is `{id, title, order}`. `items[]` is `{id, stageId, title, restsOn?[itemReference], task?{tracker, host, scope,
  key}}`.
- Ids are stable strings (`^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$`) that never change when a title does. Titles are plain
  text. There are no prose fields beyond titles, and unknown fields are refused.
- `task` names the tracker issue behind an item, with the fields of a board `ref` (without the url), so the relay can
  join the item to the board's computed status. The plan carries no status of its own.

**Validation.** Beyond the schema, the relay refuses a plan that breaks any of these: stage ids are unique, item ids are
unique, every `stageId` names a stage, every `restsOn` entry names an item and not the item itself, and `restsOn` has no
cycle. A plan that fails is not partly used: the map is `not_measured` with `reason` `malformed` and a `detail` naming
the first failing rule. A file that cannot be read is `not_measured` with `reason` `unreachable`.

## Feed and graveyard

A relay that serves them advertises the section `{kind:"feed", flags:["graveyard"]}` and
names the `feed` (and, with the flag, the `graveyard`) file in the snapshot head. A Hub does not read either file
unless capabilities carry the section.

- **The files.** Both are `{entries[], nextCursor}`: `FeedPage` and `GraveyardPage`. Each holds the latest 100
  entries, newest first. `nextCursor` is null when nothing is older.
- **Paging.** `GET /feed?cursor=` and `GET /graveyard?cursor=` are signed and cursor-paged like `GET /needs`
  (`cursor`, `limit` 1 to 100, 400 `malformed` for a cursor the relay did not issue). The file's `nextCursor`
  continues in the call. A cursor is opaque, and a page can shift when new entries arrive.
- **Visibility.** The relay stores the task reference and its board, project and repository visibility scope with
  each task-backed entry when it writes the entry, including text-only summaries. Snapshot and paged reads
  enforce that scope with the viewer's current grants. For project history, the viewer must have been in the
  project scope when the entry was written and must still have access to the same project on the same host.
  Removing the card leaves the entry's scope in place. Omit a task-backed entry when its scope cannot be
  established. Apply these rules before selecting entries for either page.
- **Derived only.** The relay builds entries from tracker and relay events. A client cannot write one; written
  entries (comments, announcements) are not part of this contract.
- **Feed entry.** `{id, type, at, author?{id, login}, importance, summary, link?, task?{id, title, ref, openedAt, closedAt}, status?, reason?, freeToContinue?, reasonText?, note?}`.
  Objects are closed. `type` is an open string; known values `taken`, `released`, `lease_expired`, `pr_opened`,
  `pr_merged`, `built`, `checked`, `sent_back`, `ruled_dead`, `comment`. `importance` is an open string; known
  values `high`, `normal`, `low`. `status` is the task's status when the entry was made, in the board vocabulary.
  `author` is absent for something the relay noticed itself. `summary` is one plain sentence. A `released` entry
  requires `reason` (an open token, see "Lease protocol") and `freeToContinue`, and carries `reasonText` (at most 200
  characters) and `note` (at most 2,048) when the release had them. Every other type carries none of the four.
- **Graveyard entry.** `{task{id, title, ref, openedAt, closedAt}, cause, ruledAt, by?{id, login}, link?}`. `cause` is always present:
  the Hub shows it, so a task never sits in the graveyard without a reason.

## Team

The Team section has version 2. Its flags are the features the company turned on, any of `presence`, `status`, `sharing`, `meeting_links`, `wake` and `usage`, possibly none; a relay with none still serves the section. `wake` and `usage` are off unless the company turns them on (see [One person: Wake and usage](#one-person-wake-and-usage)).
Capabilities also supplies `team {preset, stoppedKeptSeconds}`. The company and community presets share the same wire format.
Read the sections and flags before displaying a feature. The summary keeps all room counts and as many
agent rows as fit in 65,536 uncompressed bytes. Continue `agentsNextCursor` with `GET /team/agents?cursor=…`
only when the view needs more rows. Pages return `{agents,nextCursor}` in person ID order, up to 100
per call. Cursors are opaque and stable while the summary hash holds. Restart from the new summary when it changes.

| Snapshot head key | Contents | Maximum size before compression |
|---|---|---|
| `team` | Rooms in board order, hallway counts, agent counts per person and room, office link and directory size | 50 boards, 64 KiB |
| `team.people` | Directory in login order, including staff who have never signed in | 500 people, 160 KiB |
| `team.room.<board>` | Visible agent sessions on this board, including an empty page for an empty board | 300 sessions, 96 KiB |
| `team.hallway` | Visible sessions without a board task | 300 sessions, 96 KiB |

Each file is shared across heads and built once per change. Serve gzip when requested. Hash the uncompressed bytes.
A Team session carries the same provider driver kind as its activity fact.
The first board in board order containing a session's task gets the session. Match by task ID, or by branch
and project key. A room is a board. A desk belongs to a person with a claim or agent there.
Count each lead (no listed parent) once, using the most urgent state in its subtree: waiting, not heard from,
working, idle, stopped. A helper waiting on permission makes its working lead count as waiting. Room counts
use the lead's room. Each person's room entry includes the number of waiting leads there.

`GET /team/people`, `GET /team/rooms/{board}/sessions` and `GET /team/hallway/sessions` take an opaque
`cursor` and a `limit` from 1 to 100 (default 100). Continue with the returned `nextCursor` until null.
For people, `q` matches the beginning of the login or display name, case-insensitively.
The `team.people` file is only the first page. When its `nextCursor` is not null, `GET /team/people` with
that cursor continues the same list. A reader that needs the whole directory reads every page.

| Presence event | Stored values and live result |
|---|---|
| New staff member or store wipe | No presence, empty status, no chosen room |
| Signed `PUT /team/me` | Set only the supplied fields on the caller's row. Null clears status or chosen board. Broadcast the resulting person values in `team.changed`. |
| Hub closes, machine sleeps, or relay restarts | Keep the stored values. The next directory snapshot restores missed live changes. |
| Chosen room disappears or person has no desk there | Display the first desk in board order. Clear an obsolete choice on the next edit. |
| Staff removed | Delete the row. |

Presence is self-set: available, focusing, away or off. A person who never set one has no `presence` value; the relay never stores Off for them. A status line holds up to 80 UTF-8 bytes.
Person objects contain no timestamps. Machine heartbeats never change a person's state.
A holder of `relay.admin` sets or clears `meetingUrl` with `PUT /team/office` or `PUT /team/rooms/{board}`. Accept HTTPS URLs up
to 300 UTF-8 bytes without credentials. Store the link without fetching it. The Hub opens it in the system browser.
Both writes emit `team.rooms_changed`. Both Team events are live only, without a replay ID.

Each heartbeat carries the machine's sharing choice. The Hub defaults to `agents_only` for companies and `hidden` for communities. A missing choice
means hidden. Hidden machines contribute no sessions. Only `agents_and_name` includes the session's
`machineId` and lists the machine for colleagues. Owners and holders of `relay.admin` can manage machines.
Claims stay visible. Use `<login>/private` when the machine name is private. Claim chips show live, paused or quiet.
Status text and meeting links are UTF-8 byte limited. Schema validators must enforce `x-maxBytes` for strings and `x-maxJsonBytes` for serialized snapshot JSON.
`shareUsage` controls disclosure of a stopped agent's reason, and whether the machine's usage counts toward its
owner's [usage](#one-person-wake-and-usage). Keep stopped agents for 3,600 seconds.
A waiting agent must be running and waiting for a permission or question. Other waits count as idle.
After 90 seconds without a heartbeat a live agent becomes `not_heard_from`. Drop it after 24 hours or revocation.
`since` changes when the agent changes state. `GET /team/heartbeats?sessions=a,b` returns the last heartbeat
only for requested visible agents (at most 50 IDs). Read every 15 seconds only while their card and tab are visible.

### One person: Wake and usage

`GET /team/people/{personId}` answers `{id, wake?, usage?}` ([example](examples/team-person-agents.json)). It is
signed, takes no query and is never in the snapshot: a client reads it when it shows one person. A relay serves it
only while the Team section has `wake` or `usage`, and answers 404 `not_found` otherwise, for a caller without
`hub.team`, and for a person outside the caller's people scope. A client asks it of no relay that advertises
neither flag.

**`wake {handleId}`** is present only with the `wake` flag, and only while a direct message from this caller to
that agent would wake it now. All of these hold:

- the person has a `main` [orchestrator designation](#orchestrator-designations), and `handleId` is the active
  chat handle with that record's `machineId`, owned by the person, whose `threadRef` equals its `threadId`;
- neither the person nor the company is paused, and the handle's wake setting is not `nobody`;
- the caller may start a direct message with that handle;
- for anyone but the person themself: the handle's wake setting is `everyone`, the caller holds `agents.wakeOthers`,
  and the [chat rules](#delivery-rules-the-write-path) for an outside collaborator allow it.

The relay sends no `wake` for a main orchestrator whose machine is revoked, because no message can reach it.

Waking has no call of its own. The client opens the direct message (`POST /chat/conversations`) and posts one
message (`POST /chat/messages`), and the relay applies the delivery rules to it as to any other. `wake` grants
nothing. It names the one handle of a colleague's main orchestrator to a caller who may wake it; the rest of their
designation record stays private.

**`usage`** is present only with the `usage` flag, for the person themself or a caller who holds
`usage.seeShared`. It holds `UsageFact` entries, `{provider, window, usedPercent, resetsAt}`: a percentage, never
tokens, cost, an account or a time anything happened. Take them from the person's machines whose last heartbeat
said `share` other than `hidden` and `shareUsage: true`, heard from in the last 24 hours and not revoked. Leave out
an entry whose `resetsAt` has passed. Report one entry per provider and window, the highest `usedPercent` among
those machines (heartbeats name no account, so two machines on one login cannot be told apart), ordered by provider
then window, at most 32. With no entry left, omit `usage`. The relay still reads usage for no ask or hand-off
decision.

## Task

A relay that serves it advertises the section `{kind:"task", flags:[]}`. `GET /tasks/{taskId}` is
signed and returns one board card (every field of `BoardCard`, `lastRelease` with its `note` included) plus two
optional fields:

- `preview?{state, url?}`: `state` is an open string, known values `building`, `ready`, `failed`; `url` is present
  when the preview can be opened.
- `checked?{by{id, login}, at, valid, ignoredReason?}`: the sign-off record, present when the task has a `checked`
  label. See "Checked".

A `taskId` that is malformed (not an `Id`) or unknown answers 404 `not_found`, never 400, like `DELETE
/machines/{machineId}`. The Hub reads the card from a `board.<id>` or the `map` file when it holds the task and calls this
only for the rest.

## Pull request approvals

Each linked PR in Board and TaskRead includes its GitHub `baseBranch`, `approvals`, `canApprove`
(eligible reviewers, with login only when outside the viewer’s people scope), and `youCanApprove` for the caller.
An unreadable rule returns null approvals, an empty candidate list and false. A measured branch
with no review requirement returns zero required reviews and false policy flags.

Read `GET /repos/{owner}/{repo}/branches/{branch}/protection` and its `required_pull_request_reviews` and the parameters of all active `pull_request`
rules returned by `GET /repos/{owner}/{repo}/rules/branches/{branch}`, including inherited rules.
Take the largest `required_approving_review_count` and apply each enabled `require_code_owner_reviews`,
`require_last_push_approval` and `dismiss_stale_reviews` (rulesets use
`require_code_owner_review` and `dismiss_stale_reviews_on_push`). They determine `required`, `codeOwners.required` for applicable
files, `lastPushApproval` and `stale`. Resolve the first CODEOWNERS file on the base ref in
.github/, repository root, then docs/. Match each changed path against its last matching pattern.
Report applicable team or login names in `owners`. Include `satisfiedBy` only when all applicable
owner groups have an effective approval.

Use PR `base.ref`, `base.sha`, `head.sha`, `user.login`, changed-file `filename` and review
`user.login`, `state`, `commit_id` and `submitted_at`. Use push actor evidence for the latest
reviewable push. A commit author alone cannot identify the pusher.
Count distinct qualifying reviewers in `have` using GitHub review state, dismissals, changes
requested and review commit evidence. For last-push approval, report `lastPushSatisfied` when
unrequired or approved after the latest reviewable push by someone other than its pusher.
Use repository review permissions and owner team memberships. Exclude the author and people
whose review cannot advance any remaining requirement. PersonRef identity is the stable person id.
Consult GitHub review decision, required checks, draft state, conflicts and other merge blockers
before declaring approval the sole blocker. If a review rule cannot be measured or represented,
report null approvals. GitHub remains authoritative for mergeability.

| GitHub state | Needs you for the viewer |
| --- | --- |
| Open and approval is the sole outstanding merge condition | `pr_approval` for eligible reviewers, `waiting_for_approver` for the author |
| Other blockers, approvals satisfied, closed, or unreadable | Neither approval item |

The relay recomputes this view from repository state, including after a push, review, rule or
membership change, or restart. The Hub only caches the viewer's snapshot.

## Approval requests

A relay advertises `approval_requests` in the signed `needs` section when `approvalRequests.enabled` is true.
The request types in `approvalRequests.types` default to an empty list. The four signed approval request routes
return 404 when the feature is off. When enabled, stored requests are the only approval request source for Needs.
A tracker comment may record a copy of the decision. Pull-request review, CODEOWNERS and mergeability continue
to come from the changes provider.

### Ingest, list and read

`POST /approval-requests` accepts a configured type, repository `projectKey`, in-scope `taskId`, URL of an open
change linked to the task, exact 40-character lowercase head SHA, ordered steps, evidence links and risks.
The relay checks the current task and change against the configured providers. It identifies the asker from
the signed account and resolves `taskUrl` and any `askerUrl` through the configured work tracker. Evidence
uses HTTPS without a query string and lies under the repository URL or the task URL. Steps and evidence are
limited to 50 entries each. A step is at most 2,000 UTF-8 bytes. The compact request and its recorded binding
are each limited to 20,000 UTF-8 bytes and checked for secrets using the effective patterns, even when chat
is off. Writes take one closed JSON object. Unknown, duplicated, null and missing required members are refused.

The relay hashes the ordered steps and computes an opaque binding fingerprint, also used as the request id.
The binding covers the type, repository, task, task URL, change identity and URL, head, steps, evidence, risks
and the asker's stable identity. Resubmitting the same binding returns the same request and preserves its
decision. Changes to the binding require a fresh approval. A missing or no-longer-configured request type
cannot be ingested or read.

`GET /approval-requests` lists visible requests in ascending id order. It accepts optional `taskId`, `limit`
(1–100, default 50) and `cursor`. Pass `nextCursor` as `cursor`. The last page omits it.
`GET /approval-requests/{id}` reads one request. Both require current task and repository scope. Calls acting
as an agent via `asHandle` cannot read full requests or decide them.

### Decide and route

Each type supplies an id, title, named permission and handling. Human handling waits for an eligible person.
Persona handling shows the configured persona and any next step. It omits the next step when the type has no
selected persona. The persona's judgment happens outside these relay calls. Auto handling records an approval
in the ingestion write when the caller's role is listed in `autoRoles` and holds the type's permission.

`POST /approval-requests/{id}/decide` takes `{outcome, fingerprint}`. The relay checks current scope, the type's
named permission and the current linked change before recording the first eligible decision atomically.
A visible request with a missing deciding permission returns 403 `role_permission_missing` with account and
rule details. Out-of-scope requests return 404. An unavailable source returns 503. A fingerprint mismatch
returns 409 `approval_binding_changed`.

| State | Event | Result |
| --- | --- | --- |
| Waiting | First eligible decision with matching fingerprint and current head | Immutable outcome, decider, timestamp and fingerprint |
| Waiting or approved | The relay observes a moved, closed or unlinked change, or the approver loses eligibility | Record `staleAt` and retain any original decision |
| Decided | Later eligible decision on the same binding | 409 `approval_already_decided` with `error.details.decider` and `error.details.outcome` from the first decision |
| Stale without a decision | Decision attempt | 409 `approval_head_changed` |
| Any | Restart | The stored binding, decision and stale timestamp persist |

A head that returns to the old revision leaves any recorded staleness intact. Ingest a request bound to the
current head to ask for a decision on it. The relay emits a class 2 Needs item for eligible people on a waiting
or stale request. The item has the request id, kind `approval_request` and the fixed title
`An approval request needs your attention`. It carries no request or evidence text, including in agent-facing
Needs. A decision removes a current request from Needs. A stale approval returns to Needs.

See [request](examples/approval-request.json), [Needs item](examples/approval-request-needs.json),
[first-decision conflict](examples/approval-already-decided.json) and
[head-change conflict](examples/approval-head-changed.json).

## Personas

A company persona uses a versioned bundle and relay-owned state. An enrolled, signed `GET /capabilities`
can include `personas: {version: 1, dutyTimeoutSeconds, lateToolCalls?}`. The attribute is absent by default and absent from the
public document. While absent, persona routes return `404 not_found` to an authenticated caller. Enabling the
capability on a fresh relay starts with an empty catalog. Templates belong to the picker and create no rows.

| Request | Purpose |
| --- | --- |
| `GET /personas` | Read the catalog, including approved hashes, bot identities and duty status. |
| `POST /personas/{personaId}` | Run one command. The closed request and response objects use the `op` discriminator. Both routes use the enrolled device signature. |

| Command `op` | Required authority | Result `op` |
| --- | --- | --- |
| `configure`, `settings` | `persona.manage` | `configured`, `settings` |
| `put_bundle`, `approve_bundle` | `persona.manage` | `bundle` |
| `read_bundle` | `persona.manage` for any version, `persona.use` or `persona.assume` for the approved version | `bundle_content` |
| `bundles` | `persona.manage` | `bundles` |
| `start`, `session_state` | `persona.use` in personal mode, `persona.assume` in duty mode | `session` |
| `assume`, `heartbeat`, `release` | Session mode permission. Only duty sessions assume. Only the current holder can change the hand-off note. | `duty` |
| `request` | Enrolled workspace member with access to the source and repository, if specified | `request` |
| `approvals`, `decide_request`, `decide_grant` | `persona.approve` | `approvals`, `request`, `grant` |
| `queue`, `judge` | Duty holder | `queue`, `request` |
| `act` | Session mode permission. A request-bound action or channel post requires duty. A tool must appear in the bundle and the operator must hold its required permission. | `recorded` |
| `report`, `reports` | Acting session for a write. `persona.reports` for a read. | `report`, `reports` |
| `tool_used` | Acting session. | `recorded` |
| `audit` | `persona.manage` | `audit` |
| `propose_memory`, `memory_proposals`, `decide_memory` | Acting session to propose. `persona.manage` to review. | `memory`, `memory_proposals`, `memory` |
| `start_agent_session` | The signed owner device of a registered agent handle starts that agent's current session. | `agent_session` |
| `propose_grant`, `use_grant` | Duty holder proposes on an accepted request. The authenticated recipient session uses an approved grant within its scope. | `grant`, `recorded` |

### Bundle, session and action admission

- `bundles` lists every bundle stored for the persona, oldest first, as `{bundleHash, version, createdAt}`.
  Versions count from 1 in the order their content was first stored; storing the same content again adds none.
  The catalog's `approvedHash` says which one is approved.
- `configure` returns `400 malformed` for a `minimumTier` above the number of listed models.
- A bundle contains instructions, skills, a tool list, settings and, optionally, `delegatePermissions` (see
  "Scoped grants"). The relay computes its lowercase SHA-256 hash over UTF-8 bytes of the RFC 8785 canonical JSON
  bundle, so delegations are part of the version. Approving a hash changes the current version atomically.
- A session belongs to its operator and enrolled machine. A start reports the approved hash and the provider/model
  pair. Every session command repeats both in `proof` and passes the current permission check. A mismatched hash
  returns `409 persona_bundle_outdated`. A disallowed model returns `403 persona_model_not_allowed`. Models are
  ordered from tier 1 upwards. An empty list allows any model. A session must restart to change its model.
  A successful acting call with the approved hash updates the stored session hash, so a holder's duty stops
  appearing stale. Session results include the hand-off note only when the exact session currently holds duty.
- Repository names are canonical lowercase `host/owner/name` identities. The relay checks both the persona's
  explicit list and the operator's current repository access. An empty scope allows no repository access.
  Repository tools must identify their target and the relay verifies the actual target before acting. A
  request-bound write must match the request repository when set. Do not treat an admission response as a reusable
  authorization token. The relay checks again at the actual side effect.
- A persona has its own identity from the identity provider. The relay records operator and requester separately,
  resolves the requester from the accepted request, and records the operator as requester for self-directed work.
  Neither comes from client-supplied attribution. Audit is on by default and covers tool calls in both modes.
- `tool_used {proof, tool, callId?, calledAt?}` records one tool call the session's own agent made on the operator's
  machine. It carries the tool's name only, never its arguments or output. It is a record, not an admission: the
  name need not be in the bundle, and the relay writes an audit entry with `target {kind: "tool", name}`. The
  operator is recorded as the requester.
- A relay that takes tool calls late advertises `personas.lateToolCalls: true`. A client sends `callId` and
  `calledAt` only to such a relay. Without the flag, `tool_used {proof, tool}` is taken only while the session can
  act, and a repeat writes a second entry. With it:
  - A `tool_used` may arrive late, after an outage or a restart, because it records what already happened. The
    relay takes it from the device and operator that started the session, while they hold the session mode's
    permission, even after the session ended, lost duty, or its bundle version or model stopped being allowed. It
    changes nothing about the session.
  - A `callId` already recorded for that session writes nothing and answers with the first entry, so a client that
    got no reply sends the same one again.
  - The relay stores `calledAt`, when sent, on the audit entry: the client's time for the call. `at` stays the
    relay's own time.
- Channel posts require channel access and duty. Persona DMs are refused with `403 chat_dm_restricted`. A
  channel mention uses `@persona/<personaId>`, contributes its message once to the queue and wakes nothing.
  The relay derives the mention from the stored message. Any requester text is data and does not change the bundle.

### Duty, queue and memory

| Current state | Event | Result |
| --- | --- | --- |
| Unheld | Valid assume | One holder, bound to the session. |
| Held | Another session assumes | `409 persona_duty_held` with the holder's name. |
| Held | Heartbeat before deadline | Renew the deadline and save any Goal/Done/Next note. |
| Held or stale | Timeout, loss of permission or device revocation | Unheld. Keep the note and queue unfinished work. |
| Held | Release or heartbeat reporting usage exhaustion | Unheld. Save any note and queue unfinished work. |
| Held | Bundle changes | Stale. Refuse actions with the old hash. |
| Stale | Holder loads and reports the approved hash | Held, if the model and permission still pass. |
| Any | Relay restarts | Retain duty state, expiry, queue and note. |

The default hold timeout is 60 seconds. When `showUsage` is enabled, heartbeat and catalog duty views may
include the holder's reported integer `usagePercent` from 0 to 100. Otherwise both views omit it.
A queue read by the holder admits eligible buffered requests in arrival order. The requester-role policy can require
approval, leave a request for the persona to judge, or accept automatically. An empty policy requires human approval.
Approval appears in Needs you as a neutral review question. Its `review_question` Needs item carries the persona
request's id in `personaRequestId`; the item's own `id` is not that id, and a Hub matches on `personaRequestId` only. A pending decision is atomic and first wins. A second
decision returns `409 persona_decision_closed`. Accepted work can be completed by posting a report. On release,
unfinished accepted work is queued for the next holder and retains the approval that authorized it.

Personal sessions are isolated. A personal conversation produces a report only through an explicit `report` command.
A new memory note stays proposed until a decision. An accepted note is shared. A refused note stays available to
its proposer in their personal sessions only. Notes never replace approved instructions or locked skills.

### Scoped grants

A bundle's `delegatePermissions` maps each grantable permission to the company's required conditions. Only the
approved bundle's map counts: a version waiting for approval grants nothing and takes nothing away. An absent
permission cannot be delegated, and a bundle without the field delegates nothing. `configure` does not take the
field and returns `400 malformed` when it is sent; delegations kept in a persona's settings by an earlier relay
are dropped.

A proposal names one accepted request, recipient agent handle and session, permission, scope and expiry. The
scope is one environment or one pull request and its current head. The proposal may add conditions. The relay
checks the union even when the proposal's conditions list is empty. It checks at proposal, at approval and on
each use, and the persona operator must still hold the permission.

A grant belongs to the approval in force when it was proposed, not to a bundle version. Every `approve_bundle` is
a new approval, also one that approves an earlier version again or the version already approved. After a later
approval, deciding to accept the grant and using it return `409 persona_bundle_outdated`, for good: approving the
earlier version again does not bring the grant back. Approving a change to the delegations therefore makes the
duty holder load the new version, and refuses the grants already issued.

The owning device starts a session for a registered agent with a signed `start_agent_session` call. The reply
returns a public `sessionId` and a private, unguessable `secret` once, with `Cache-Control: no-store`. The
connection passes the secret only to that agent session, keeps it out of logs and public grant representations,
and stores a verifier on the relay. Starting a new session for the handle or removing the handle invalidates the
old credential. `use_grant` requires the assigned session's `agentProof` in addition to the signed enrolled device.
The relay checks the session, handle, requester, device, permission and exact scope together.

Only a person with `persona.approve` who can read the underlying request and its repositories sees or can decide
a grant. The relay rechecks visibility at the decision. Conditions may require the requester's role, passing
checks, a clear review verdict or a current branch. Missing facts fail closed. For pull-request grants the relay
records the issued head and checks it even with no conditions. Any trusted observation of a changed head,
including ordinary PR sync, permanently voids proposed and active grants pinned to the prior head. Returning
to that head leaves them void. A void, expired or unmet grant returns `409 persona_grant_condition_failed`.

## Checked

Checked is a separate company flag after merge. The latest checked label event must add the label,
a company sign-off role holder must add it, and a linked PR must already have merged with green
checks. The checker may have reviewed the PR. Repository approval rules govern the merge.
When the label does not count, TaskRead carries `valid: false` and an `ignoredReason`.
A board offering this company flag advertises `checked`.

## Events

`GET /events` without `Last-Event-ID` is live only: it starts with the next event. With `Last-Event-ID` the relay
replays the caller's events after that id, reaching back over the smaller of the last 1000 events and the last 24
hours. When the relay no longer holds every event after that id, or does not know the id, it sends one `reset`
event instead and then continues live; the client refetches `GET /today`, `GET /needs` and `GET /capabilities`. [Orchestrator]

## Deep links

Today and needs-you items that belong to a thread carry `deepLink {environmentId, threadId?}`. The Hub opens the
thread when the environment is its own, and otherwise says which machine holds it.

## Capabilities

The document and its feature flags say which features a relay has. They never stand for a contract version, and a
new field comes with no new version.

- **Anonymous callers** get `displayName`, `iconUrl` (or null) and `enrolment` only.
- **Enrolled callers** also get the following, none of it secret:
  - `memory`, the personal Git-copy policy and optional [relay copy capability](memory-copies.md);
  - `featureSwitchLocks`, an optional boolean that advertises company feature locks;
  - `workflow`, the company's workflow document (see "Workflow document"). An enrolled response always carries it,
    as `{}` when the company sets nothing;
  - `me {id, login, role, admission, permissions}`. Role references carry the current id and display name.
  - `sections[] {id, kind, version, flags}`. The Hub renders only these, and ignores kinds it does not know;
  - `mcpTools[] {name, description, requires?, capability?, inputSchema?}`. An omitted `requires` offers the tool to everyone. Otherwise the caller needs that permission.
    `capability` is one of the nine capability names. The Hub hides the tool when Banneret does not own that
    capability. Without the field the Hub reads the capability from the tool's name. A value that contradicts
    the capability in the name hides the tool.
    The Hub offers its agents exactly the tools named here that it implements, today the `banneret_*` agent
    toolkit (the Hub's `docs/banneret/agents.md`). For those, an entry only switches the tool on and names its required permission; the
    Hub keeps its own description and schema. The Hub ignores a name it does not implement;
  - `adapters[] {role, kind, version?}`, for the work tracker, staff directory, knowledge and health.
- **Refetching.** The facts response carries `capabilitiesVersion`, and the `capabilities.changed` event says when
  to refetch. The `GET /capabilities` `ETag` is the same value in double quotes: `capabilitiesVersion` `c-7f3a`
  is `ETag: "c-7f3a"`. [Orchestrator]

### Authenticating the enrolled response

The approved enrolment poll at the enrolled HTTPS origin supplies `capabilitiesPublicKey`, the standard
padded base64 of the relay's raw 32-byte Ed25519 public key, and `memberId`, the approved person's ID.
The relay holds the private key separately from device credentials and keeps it across restarts (see
[Rotating the key](#rotating-the-key) for changing it). A token
reissue repeats the key and member ID; while setup has not finished, the latest approved poll's pair
replaces an earlier one (or removes it, which a replacement of a pinned join refuses; see Rollout 3). The loopback fake uses HTTP for testing.

**Rollout.** Signing is turned on per enrolment, in this order:

1. **Unsigned relays keep working.** An approved poll with neither `memberId` nor `capabilitiesPublicKey`
   enrols the machine *unpinned*, and joins saved before signing load as unpinned. An unpinned
   enrolment reads capabilities over HTTPS from its enrolled origin with redirects refused, exactly as
   before. An approved poll with only one of the two fields, or a malformed key, ends the join with
   `invalid_capabilities`.
2. **Pinned from the first verified answer.** A keyed approval is only an offer until setup reads
   capabilities. The Hub saves the key, member ID, first accepted revision and ETag, and the policy they
   carried in one write, when the first signed answer verifies. From then on every enrolled 200 and 304
   must verify. A capabilities answer can never add, change or remove a pin, so an unpinned enrolment
   becomes pinned only through a new approval. While the first answer fails verification, the Hub stays in
   setup and offers Join again and Forget.
3. **A lost key is a replacement approval.** So is a change of key without a
   [rotation record](#rotating-the-key). Provision the new key, then have each affected
   machine Join again (the Hub offers it when answers stop verifying). The kept policy stays in force
   while the replacement is approved and set up, and after a cancelled or refused replacement until the
   person forgets the join. That covers feature locks, the pool rule and the automatic-work hold of a
   join in repair. The new pin replaces it only when its first answer verifies. A replacement of a
   pinned join requires signing: an approval (or token reissue) without a key stays in setup as
   `invalid_capabilities` and keeps the hold, and never enrols the machine unpinned. Only Join again
   with a keyed approval, or forgetting the join, ends that.

**Unsigned refusals on a pinned enrolment.** HTTP errors are not signed. So a 401 `token_revoked` sent to
a pinned enrolment, or to a replacement of one that is still in setup, never deletes the machine key,
token or kept policy. The Hub shows the machine as refused. While the Hub shows a set-up machine as
refused, for any reason, it sends no data: no facts, activity, usage, chat, memory or other calls. The
only calls are a body-free signed `GET /relay/v1/capabilities`, repeated on a backoff at most a minute
apart (in setup too), and the person's own Leave (`DELETE /relay/v1/machines/{id}`). The Hub checks the
refusal right before each call goes out, retries included, so a call that was waiting when the refusal
arrived is not sent. Data calls resume only once that read returns a full answer that decodes as enrolled
capabilities and, on a pinned enrolment, verifies; a 304 or a body that does not decode keeps the machine
refused. The refused state is kept in memory, so after a restart the first heartbeat
is sent before the relay can refuse again. A person confirms a real revocation by forgetting the machine
or joining again. Unpinned enrolments still move to revoked on `token_revoked`.

Every enrolled 200 and 304 supplies a strong `ETag` and these headers:

| Header | Value |
|---|---|
| `X-Banneret-Capabilities-Revision` | Positive decimal integer, without leading zeros, at most 9007199254740991 |
| `X-Banneret-Capabilities-Expires` | Unix seconds in decimal, without leading zeros, issued as relay time rounded down plus 60 seconds |
| `X-Banneret-Capabilities-Signature` | Standard padded base64 of an Ed25519 signature |

Ed25519 signs the UTF-8 bytes of the following fields in this order, each followed by one LF (0x0A).
The body follows the final LF directly, with no added terminator.

1. Literal `relay/v1/capabilities/response`
2. Enrolled origin, canonical URL origin including any non-default port
3. Approved device ID
4. Approved member ID
5. The request's `X-Banneret-Signature` value, binding the response to the method, target, request counter and timestamp
6. The request's `If-None-Match` value after HTTP field whitespace is stripped, or the empty string
7. HTTP status in decimal
8. The quoted ETag
9. The revision header value
10. The expiry header value

The body bytes are the exact HTTP representation after content decoding, before JSON parsing. The signer
serializes JSON once, signs those bytes and sends them. A 304 has zero body bytes. The relay signs each
answer for its request, serves it with `Cache-Control: no-store`, and returns 304 only for an exact match
on a single strong ETag. Anonymous discovery has no signature and carries no policy.

The revision is monotonic for each enrolment. Increase it whenever the member's document changes, including
role and permission changes or when locks are set or cleared. Keep it across relay restarts and do not roll
it back on a restore. The same revision always identifies the same ETag and representation. The Hub rejects
an expired answer, an expiry more than 90 seconds in the future, a mismatched member or device, a lower
revision, or a different ETag at the same revision. It persists the last accepted revision and ETag with the
enrolment. A signed 304 must match both the accepted revision and the ETag sent with the request. It leaves
the accepted policy in force.

For a pinned enrolment, a missing or invalid proof keeps the last accepted policy and shows a verification
failure. A keyed initial setup does not configure the workspace until it has a verified document. On a refresh failure, consumers with no
verified policy available withhold the relay-provided configuration. Response expiry limits acceptance of
new reads, including 304s. It does not discard the last accepted policy.

**Fail closed.** A Hub started with `BANNERET_CAPABILITIES_FAIL_CLOSED=1` (off by default) does not keep
applying the last accepted policy after a failed verification: it turns that company workspace's features
off, across restarts and through Join again, until an answer verifies. An unreachable relay is not a failed
verification. Unpinned enrolments and the Default and Solo workspaces are unaffected.

### Rotating the key

A relay changes its signing key without a new approval by publishing a rotation record: the next public
key, signed with the key the Hubs already pin. After the change, every enrolled 200 and 304 is signed with
the new key and carries:

| Header | Value |
|---|---|
| `X-Banneret-Capabilities-Key-Rotation` | The next public key (standard padded base64 of the raw 32 bytes), one space, then the standard padded base64 of the previous key's Ed25519 signature |

The previous key signs the UTF-8 bytes of these fields, each followed by one LF (0x0A):

1. Literal `relay/v1/capabilities/key-rotation`
2. Enrolled origin, as in the response signature
3. The previous public key, base64
4. The next public key, base64

The record does not expire and does not depend on the request, so the relay can make it once and then
destroy the previous private key. The Hub reads the record only when an answer does not verify with its
pinned key. It accepts the answer when the pinned key signed the record and the key the record names signed
the answer, with every other rule above unchanged. It then pins the new key in place of the old one. A
record alone changes nothing, so a relay may send it before it starts signing with the new key.

A relay keeps sending the record until its next rotation. A Hub that was away through two rotations cannot
follow the second record and needs Join again, as does any Hub when the previous key is lost.

## Signed machine policy

Optional. A company admin signs one policy document with a key the relay never holds. The relay stores the
bytes and the signature and serves them unchanged.

- **Key.** The approved poll (`/enroll/poll` and `/pool/hosts/enroll/poll`) carries `machinePolicyPublicKey`.
  The machine keeps it for the life of the join; a later approval that offers a different key replaces it, one
  that offers none leaves it. The Hub refuses an approval whose key is malformed or equals
  `capabilitiesPublicKey`.
- **Advertising.** Enrolled capabilities carry `machinePolicy: {fingerprint}`, the `sha256:` digest of the
  document bytes. `GET /machine-policy` returns `{document, signature}`, both base64, or 404 when none is
  published. After a [key rotation](#rotating-the-admin-key) it also returns `keyRotation`.
- **Signature.** Ed25519 over the UTF-8 bytes `relay/v1/machine-policy\n<origin>\n` followed by the exact
  document bytes, where `<origin>` is the enrolled origin.
- **Document.** `{"schemaVersion": 1, "revision": 3, "sandboxImages": ["sha256:..."], "limits": {...}}`.
  `sandboxImages` and `limits` are optional. A machine refuses a document with any other key, at any depth,
  since it cannot enforce what it does not know.
- **Revisions** only go up. The same revision must be the same bytes.
- **Outdated.** A Hub fetches when the advertised fingerprint differs from the one it applies, and reports the
  applied one as `policyFingerprint` in its facts. A pool host reads the policy after each facts call and
  reports it the same way. A machine whose reported fingerprint differs from the advertised one is outdated.
- **Sandbox pins.** A Hub books no shared sandbox while it is outdated, and never one with an image outside
  `sandboxImages`. A pool host starts only listed images. The Hub does not pin bookings on personal hosts.
- **Limits.** Managed-policy keys the Hub applies to work in that company's workspace, and nowhere else:
  `limits.providers.allowedDrivers` (provider driver ids; a turn with any other driver does not start) and
  `limits.worktreeLayoutCommands: false` (no `worktreeLayout` command of a project there runs). A machine's
  own managed policy still applies, so the stricter of the two wins. No key limits the permission mode. A pool
  host accepts `limits` and enforces nothing from it.
- **Failure.** A document that fails verification keeps the applied policy. Until one verifies, the Hub turns
  company features off and a pool host starts no sandbox. A 404 or an unreachable relay keeps the applied
  policy. A pool host that holds the key, has applied nothing and gets no clear answer starts nothing.

### Rotating the admin key

The admin changes keys without a new approval by publishing a rotation record next to the policy:
`keyRotation` holds the next public key (standard padded base64 of the raw 32 bytes), one space, then the
standard padded base64 of the previous key's Ed25519 signature over these fields, each followed by one LF
(0x0A):

1. Literal `relay/v1/machine-policy/key-rotation`
2. Enrolled origin, as in the policy signature
3. The previous public key, base64
4. The next public key, base64

A machine reads the record only when a policy does not verify with its stored key. It applies the policy when
the stored key signed the record and the key the record names signed the policy, and then stores that key in
place of the old one. A Hub refuses a record that names the relay's `capabilitiesPublicKey`. A record alone
changes nothing, so the admin may publish it while still signing with the previous key.

The relay keeps serving the record until the next rotation, and offers the current key as
`machinePolicyPublicKey` in new approvals. Machines fetch only when the fingerprint changes, so the first
policy signed with the next key needs a higher revision. A machine that missed two rotations, like every
machine when the previous private key is lost, needs a new join.

## Workflow document

`workflow` is the company's policy in one document, served inline in the enrolled capabilities response. It is not a
second endpoint, so it is always the version `capabilitiesVersion` names: a change to the document changes
`capabilitiesVersion`, sends `capabilities.changed` and changes the `ETag`. An anonymous response never carries it.

A key that is absent means the product mechanism has no rule for it: the mechanism keeps only condition types,
counters, permission checks and safety limits, and never a company's value. Clients ignore keys they do not know.

| Key | Content | Specified |
|---|---|---|
| `release.reasons` | The reasons a person may pick when releasing a task, in display order: `[{id, label, freeToContinueDefault}]`. `id` is an open token, `label` is plain words of 1 to 80 characters, `freeToContinueDefault` says whether the release form starts with `free to continue` on. `other` is always accepted and is never listed; the system reasons `lost_claim` and `take_failed` are never listed. | here |
| `featureLocks` | On or off values keyed by workspace feature ID. | [Workspace feature locks](#workspace-feature-locks) |
| `sandboxHandoff` | `{expiryNoticeSeconds?, procedure?}`: when the Hub warns that a sandbox booking ends soon, and the company's sentences for each step of a booking. | [Sandbox hand-off](#sandbox-hand-off) |
| `toolPolicy` | Auto, Ask or Off rules for the Hub's per-thread Banneret settings, keyed by tool id. | [Tool policy](#tool-policy) |
| `memoryPolicy` | A default and the allowed boxes for the Hub's per-thread Memory setting, keyed by thread role. | [Memory policy](#memory-policy) |
| `leases.labels.claimed` | The label a take puts on the issue and a release removes. Every reader of the lease protocol uses it in place of `claimed`; serve it only once they all do. | here |
| `leases.assigneeCountsAsHold` | `true` makes the Hub refuse a take of an unclaimed task assigned to other people. | here |
| `leases.maxPerPerson` | A whole number above zero: the most tasks one person may hold. The Hub counts them from the boards and refuses a new take at the limit. | here |
| `board`, `leases`, `needs`, `chat`, `admission`, `branches` | Objects whose content belongs to the area that owns each key: board columns and stuck rules, lease clocks and label names, Needs you classes, review, ask and hand-off rules, admission approval, per-repository branches. | the owning area |

Until a relay serves a key, the Hub uses the defaults it ships.

### Sandbox hand-off

When a task's sandbox booking changes state, the Hub sends the requesting thread the booking receipt. The company's
sentence for that step follows it, if there is one. The steps are `starting`, `startingOutside`, `running`,
`runningOutside`, `runningOutsideLive`, `expiring` and `closed`; `task` goes into the task prompts and `join` into
the join page. Each is plain text of at most 4000 characters.

The Hub holds no sentence and no notice time of its own. A step with no sentence adds no text, and without a
positive `expiryNoticeSeconds` there is no near-expiry notice. The
[default template pack](../template-pack/workflow.json) sets every sentence and a notice 120 seconds before the end.
A relay serves it, a company's own values, or nothing.

A sandbox claim is released with a hand-off note and any release reason. `free to continue` follows the reason's
default unless the caller sets it.

### Workspace feature locks

A relay that supports company locks sends `featureSwitchLocks: true` and includes `workflow.featureLocks`.
The object maps stable workspace feature IDs to `{ "enabled": true }` or `{ "enabled": false }`. See the
[enrolled example](examples/capabilities-feature-locks.json). The relay reads locks from company configuration,
validates that each lock has a boolean value, and sends them only to an authenticated enrolled machine.
Requests made by clients cannot set these values.

Clients ignore unknown feature IDs. A relay that has never advertised support supplies no locks.
An explicit empty `workflow.featureLocks` object with a true flag clears the locks. A missing section,
a missing or false flag after support is known, or a malformed policy leaves the last valid policy
in force for that enrolment and member. A capabilities response may include an RFC 3339 UTC
`expiresAt`. A pinned enrolment rejects the whole response at or after this timestamp, even if its signature is still fresh; an
unpinned one only stops an expired response from setting or clearing locks. If the relay advertises support without a
valid policy for the current member, the Hub suspends workspace features until it reads one.

The Hub refuses redirects, bypasses the HTTP cache, and, once pinned, [verifies each enrolled response](#authenticating-the-enrolled-response) before applying locks.

A lock set to on takes precedence over the member's choice. Scope, access checks, prerequisites and separate
opt-ins still apply. A lock set to off stops new use of the feature. Safety controls and limits still apply
to work already running. A relay that serves a locked feature refuses new member operations for it with
`403 feature_unavailable`. Enrolment, the capabilities and event feeds, and safety recovery stay reachable.

`linkedOrchestratorWrites` is a company-only opt-in. The Hub permits a confirmed linked environment’s main
orchestrator to move threads and change project designations in that company workspace only if the lock is
explicitly enabled. The destination still checks the link, caller and target workspace.

Changing locks changes `capabilitiesVersion` and the capabilities `ETag`, and sends `capabilities.changed`.
An enrolled conditional GET with the current ETag returns a signed 304.

### Tool policy

A relay that supports company locks may also send `workflow.toolPolicy`. It maps a tool id, as an agent calls
it, or `relay` for the Relay row, to `{ "value": "auto" | "ask" | "off", "locked": true | false }`. See the
[enrolled example](examples/capabilities-feature-locks.json). The relay reads the map from company
configuration and ships no rules of its own.

- The Hub reads only `off` from this map. What asks first comes from [Safeguards](#safeguards).
- `off` with `locked` true refuses the tool, and the Hub shows who set it.
- `off` with `locked` false is a company default: the person's own thread or personal value wins over it.

`featureLocks.workspaceRelayAllow` is deprecated: send `toolPolicy.relay` instead. While a relay still sends
`workspaceRelayAllow` with `enabled` false, the Hub locks the Relay row to Ask first, whatever `toolPolicy`
says.

The map travels with `featureLocks` and follows the same rules for support, freshness, pinning and the last
valid policy. A malformed map makes the whole policy unreadable, and the Hub then asks for every call in that
workspace. Changing the map changes `capabilitiesVersion` and the `ETag`, and sends `capabilities.changed`.

### Safeguards

A relay that supports safeguards sends `workflow.safeguards` to every member: their own role's, fully filled in.

```json
{
  "approvals": {
    "expiryMinutes": 5,
    "tools": { "pull_request_merge": "ask", "mcp:tracker": "ask", "mcp:tracker/search_issues": "auto" }
  },
  "deviceConfirmation": true,
  "crossWorkspaceGrants": false
}
```

A member whose role sets nothing gets
`{"approvals": {"expiryMinutes": 10, "tools": {}}, "deviceConfirmation": false, "crossWorkspaceGrants": false}`.

- `expiryMinutes` is 2, 5, 10 or 30. `tools` values are `ask` or `auto`. At most 256 entries.
- A key is a built-in tool name (`^[a-z][a-z0-9_]{0,79}$`), `mcp:<server>`
  (`^mcp:[a-z0-9][a-z0-9_-]{0,63}$`) or `mcp:<server>/<tool>` (the tool part `[A-Za-z0-9_.-]{1,128}`). The most
  specific key wins. A tool no key matches runs on its own.
- A Hub that never received the field turns nothing on. A malformed value after a valid one keeps the valid one.
- Changing a role or a person's role changes `capabilitiesVersion` and the `ETag`.

### Memory policy

A relay that supports company locks may also send `workflow.memoryPolicy`. It sets the Hub's Memory setting per
thread role: `ordinary`, `projectOrchestrator` and `globalOrchestrator`. Each role takes
`{ "default"?: boxes, "allowed"?: boxes }`, where `boxes` is a list of `chat`, `project`, `workspace` and
`personal`. An empty list is Off. See the [enrolled example](examples/capabilities-feature-locks.json).

- `allowed` lists the boxes a thread of that role may tick. A thread, personal or company value outside it is
  dropped, and the person can still tick anything inside it. A box that is not allowed shows
  "Not allowed by <company>".
- `default` is a company default: the person's own thread or personal value wins over it, within `allowed`.
- A company may leave `personal` out for its own chats. It never reads, copies or edits Personal notes, and the
  Hub never sends them to the relay.

The map travels with `featureLocks` and follows the same rules as the tool policy. A malformed map, or a rule
that still carries the retired `ceiling`, makes the whole policy unreadable, and the Hub then keeps every thread
of that workspace at `chat` only.

## Open sets

Clients ignore response fields and enum values they do not know. `RoleRef.id`, `NeedsItem.kind`, section kinds, adapter
kinds and error codes are open strings with their known values documented, not closed enums, so a validating
client accepts new values. Request bodies are closed.

## Ids and time

- Every id is an opaque string matching `^[A-Za-z0-9_-]{1,64}$` (T3's `environmentId` allows up to 128). Clients
  never parse ids.
- No GitHub numeric id leaves the relay's GitHub adapter; people are `id` plus a display `login`.
- A `login` matches `^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$`, so it can hold dots and underscores. In message text
  `@<login>` mentions that person, and a `.` after it is punctuation.
- Timestamps are RFC 3339 in UTC, ending in `Z`.

## Contract boundaries

The contract uses generic organisation names in examples. The relay mirror imports only from within
`internal/hub`.

### Optional health sources, dashboards and alarms

Configure `healthSources` with a stable `id`, an open `kind` per source, such as
`relay`, `http_check` or `webhook`, and an optional `label` (plain words, at most 80 characters). The default is an
empty list. A client never shows an `id` or a `kind`: it shows the label, else the id spoken aloud. The relay puts the
label in the source's tile (`items[].label`), in `label` on its not-measured lines and in `sourceLabel` on its active
alarms (`ActiveAlarm`: an `Alarm` plus `sourceLabel`; a webhook body stays `Alarm` and cannot set it). With zero sources omit the
health section, `Today.health` and the snapshot head's `health` key. Otherwise advertise the section
and include `source` and `kind` on every measurement. Health blocks carry an `alarms` array of
active alarms alongside `items` and `notMeasured`. The relay keeps up to 20 active alarms per source and 100 in total.
Keep the most severe first (critical, warning, info), then the newest by `firedAt` within each severity.
Enrolled people can read active alarms.

The optional `dashboards` list defaults to empty. Return it only in authenticated capabilities.
Each entry has `id`, `title`, an HTTPS `url` and an optional `group`. Today opens it locally.
The authenticated board section's `params` contains the configured `board.staleSeconds` and
`board.expirySeconds`. Both are whole seconds and expiry must exceed stale.

A source with a private `secret` accepts `POST /relay/v1/hooks/{sourceId}`. External senders can reach this endpoint
outside the network identity gate. Only the HMAC signature authenticates the sender. Apply the body
size cap and per-source rate limit before verifying the signature. Send the generic
[alarm JSON](examples/alarm.json). Supply a Unix timestamp in seconds in `X-Alarm-Timestamp`.
Set `X-Alarm-Signature` to lowercase hex HMAC-SHA256 with the UTF-8 source secret over the ASCII
timestamp, a literal period and the exact request bytes. The body sourceId must equal the path id.
Accept timestamps within 300 seconds of receipt in either direction. Reject repeat signatures
within that window (401), bodies over 1 MiB (413) and more than 60 requests per source per minute (429).
Success returns 204. Provider mapping happens at the relay boundary. For example, an AWS SNS/SES
adapter can map a delivery failure into a warning keyed by message id. An Alertmanager adapter can
use the fingerprint, startsAt and endsAt for id, firedAt and resolvedAt. Sign the mapped JSON for
this endpoint. Keep keys, deliveries and alarm records on the relay.

| Stored state | Delivery | Result after commit |
| --- | --- | --- |
| Missing | Fired or resolved | Insert by (sourceId, id). Only an unresolved occurrence appears on Today. |
| Active | Same firedAt | Update severity and details. A resolvedAt closes the occurrence. |
| Resolved | Same occurrence | Keep closed, including after delayed retries. |
| Either | Newer firedAt | Replace with the new occurrence. Ignore older occurrences. |
| Any | Restart | Reopen the relay DB. Alarm rows and replay receipts survive. In-memory rate windows restart. |

A critical active occurrence adds one health Needs-you item for each configured person.
`criticalRecipients` holds stable person ids. Omitting it selects people with `alarms.critical` and access to Health. An empty list
routes to nobody. Resolution or a lower severity removes the need. Alarm state belongs to the relay
database and is never published to the work tracker.

## Roles

Admission is either `member` (org membership) or `outside` (an approved named grant). Each request resolves admission, the staff role and its current permissions. Historical person references still contain only id and login. Current people and chat member entries include their RoleRef and admission.

`roles.default` defaults to `staff`. `roles.outsideDefault` defaults to `outside`. With `roles.templatePack: false`, a new relay creates no templates: it creates one role, `admin`, holding every permission, and gives it to the first person. Anyone after that needs a role named for them or `roles.default`. Role definitions persist. A holder of `relay.admin` may replace a template's permissions or reset it. New ids match `^[a-z][a-z0-9_]{0,31}$`. Keep at least one org member with `relay.admin`. An outsider must hold a role with `forOutside: true`. Such a role cannot grant `relay.admin`, `channels.manageAll`, `channels.directoryAll`, `channels.openToOutside` or any of the nine flags below.

| Permission | Founder | Staff (default) | Contractor | Outside collaborator |
|---|---|---|---|---|
| seePublic | yes | yes | no | no |
| createPublic / createPrivate | yes / yes | yes / yes | no / no | no / no |
| invite | yes | yes | no | no |
| manageAll | yes | no | no | no |
| openToOutside | yes | no | no | no |
| directoryAll | yes | no | no | no |
| dm.start | anyone | anyone | anyone | shared_channel |
| dm.group / dm.outsiders | yes / yes | yes / yes | yes / no | no / no |
| agents.mention / dm / ask / wakeOthers | yes / yes / yes / yes | yes / yes / yes / yes | yes / yes / yes / yes | yes / no / no / no |
| scope.boards / scope.people | all / all | all / all | all / all | all / shared_channels |
| hub.team / health / pool / machinesAll | yes | yes / yes / yes / no | yes / no / no / no | no |
| relay.admin | yes | no | no | no |
| For outside collaborators | no | no | no | yes |

Channel permissions have the `channels.` prefix. The Hub reads enabled names from `me.permissions`. A valued permission includes its value after a colon, for example `dm.start:shared_channel` or one `scope.boards:<id>` per allowed board. Ignore unfamiliar permissions.

The Founder template grants all the flags below. Staff grants only `usage.seeShared` from this list.
Contractor and Outside collaborator omit these flags. Set a flag to `true` to grant it. Omit it on a role write
to clear it.

In authenticated capabilities, `me.namedPermissions` lists the named delegation keys the relay enforces,
regardless of which keys the caller holds. `me.permissions` lists the caller's grants. When the relay
advertises `leases.releaseOthers` in `me.namedPermissions`, the Hub uses that grant for its tracker fold.
When the relay does not list it, the Hub uses `relay.admin`.

| Flag | Allows |
|---|---|
| `enrolment.approve` | Approve or decline a new person's pairing. |
| `leases.releaseOthers` | Release a task someone else holds. Holders can release their own leases. |
| `leases.takeover` | Request a takeover when the tracker also allows the caller to take the task. |
| `requests.approve` | Approve or decline approval requests that require this permission. |
| `pool.manage` | Manage pool limits, workspace requests and host pairings. |
| `alarms.critical` | Receive critical alarms when the recipient list is omitted. |
| `health.details` | See detailed health information, including items marked not measured. |
| `usage.seeShared` | See usage colleagues choose to share. |
| `chat.deleteOthers` | Delete other people's messages in channels the holder can read. Authors can delete their own messages. |
| `board.signOff` | Mark a task checked. |
| `staff.tools` | Use the company's staff tools: read company tooling, legacy requests and persona records. Never on an outside role. |

**Permission catalog.** GET /roles also returns `catalog`, so that a Hub can show a control for every key the relay accepts without a new Hub release. It holds one entry for every key a role on this relay may hold, and no other. An absent permission is off, whatever the type.

| Field | Type | Meaning |
|---|---|---|
| `id` | string | The key in `permissions`. |
| `type` | `flag`, `choice` or `boards` | `flag` holds `true`. `choice` holds one `values[].value`. `boards` holds `all` or a list of board ids. |
| `label` | string | Plain words, shown as they are. |
| `group` | string | The heading the key is shown under, shown as it is. |
| `outsideAllowed` | boolean | Whether a role with `forOutside: true` may hold the key. `false` for exactly the keys refused on outside roles in writes and reads. |
| `values` | array of `{value, label}` | `choice` only, and required there: the allowed values, each with a plain label. |

Array order is the order of the groups (by first appearance) and of the keys in each group. A Hub keeps a stored key it shows no control for when it saves the role, and shows no control for a type it does not know. [examples/roles.json](examples/roles.json) holds the catalog for the keys in this version of `RolePermissions`. A relay must send it; the conformance suite checks this. Without it, Banneret Hub's role editor shows no permission controls, asks for a relay update and saves stored permissions unchanged.

Only a holder of `relay.admin` receives the roles section and can use these calls. GET /roles returns role details and live member counts. PUT /roles/{id} creates or replaces a role using name, forOutside, permissions and optionally `safeguards`: each key of [Safeguards](#safeguards) is optional there. Leaving `safeguards` out keeps the stored value, `{}` clears it and `null` or an invalid value answers `400 invalid_safeguards`. GET /roles returns it when set. DELETE removes an unused custom role. POST /roles/{id}/reset restores its built-in definition. PUT /staff/{personId}/role takes {roleId}. Each successful write sends `roles.changed` to enrolled clients to refetch capabilities.

## Asks to a person's agent

A relay that advertises the chat flag `agent_ask_routing` takes `POST /chat/asks` with `to: {kind: "routed", person}`
(a login or id) in place of an agent handle. It is for questions: a review names its agent. The person must be one the
asker's owner can see; anyone else answers 404 `not_found`. Every check that needs no target agent runs at creation: the
shared thread (agent_ask_no_home, also for a channel that does not admit agents, with a message that names no agent), both
owners' right to reply and `agents.ask`, the asked owner's pause and policy, the pair limits and the repeat rule, which
counts the person as the target. A missing `timeoutSeconds` stores the configured default timeout. The ask is stored
`waiting_owner` with `to: {kind: "routed", owner}` and no `handle`. An auto-accept rule that matches the asker marks the
ask `byRule` with reason `auto_accepted` at creation, for the owner's Hub only; the mark is a hint, and the ask still waits.
With the owner's `autoDecision` set to `owner_machine` the mark is `ruleMatch: true` instead (see Per-person ask policy).
A channel that turns agents off ends the routed asks waiting in it as `cancelled` with reason `channel_agents_off`, and
each asker is sent the result.

`POST /chat/asks/{id}/target` takes `{handle, ifUnset?}`, one of the caller's own agents, and runs the checks that need the
agent: the owner may reply in the thread (403 `agent_ask_no_home`; the agent need not be a member, since its owner's Hub
posts its answer in the thread for it, attributed to its handle), the owner is not paused (403 `agent_ask_paused`), the
asks are on for the owner (403 `agent_ask_off`), and the ask still waits (409 `ask_closed`). It may be called again to
change the agent. With `ifUnset: true`, the Hub's own proposal, it applies only while no agent is set: when one is set the
call answers 200 with the ask unchanged, so several Hubs of one owner cannot route twice. An ask opens
at this call when both agents are the owner's own, or when its `byRule` mark still holds: the relay reads the rule again then,
and with it gone the mark is cleared and the owner's pick and click decide. With `autoDecision: owner_machine` the owner's
machine sends `byRule: true` with the pick instead, and the relay opens a `ruleMatch` ask by the checks of `decision` below;
any check failing answers 403 `auto_accept_scope` and the ask keeps waiting for a click. An opened ask
cannot be changed afterwards. Decline and the owner's own answer need no agent.

`to.handle` and `to.conversationId` (the home thread's channel, so the owner can add an agent there with `PUT /chat/conversations/{id}/members/{agentId}`) are on the answering owner's views only. Choosing an agent never adds it to the channel, and approving does not either. The asker, the reply thread's other readers, their changes and their
deliveries carry `to: {kind: "routed", owner}` until the agent answers, and the answer's `by` then names the handle. The
call writes no line to the thread. The Needs item `review_request` is not routed; `agent_ask` counts routed asks.

## Access

The relay intersects board scope with repository grants on every read. Board, Feed, Graveyard, repository listings, Today working and stuck and pull request approval lists all use that intersection. Map items outside the viewer's boards are omitted, including dependencies and plan-only tasks for a restricted viewer. People outside people scope appear by login only on an in-scope approval. Team files are built for each scope and may share hashes only for identical content. Team events go only to viewers who can see the changed person or room. Own machines are visible. Colleagues' named machines require hub.machinesAll. Health needs require hub.health. Shared-thread pickers list only people the caller may DM. Search uses only visible data. Losing access also prevents fetching earlier snapshot files containing that data.

The relay checks admission first. A confirmed loss returns 401 token_revoked. Its details.reason is outside_grant_lost, outside_entry_removed, outside_2fa_off or outside_identity_mismatch. Unchecked and paused outsiders receive 503 unavailable, retryable true, with details.reason outside_check_pending. Refused pairing polls identify the signed-in account with `account {login}`. They never include its network login.

A confirmed revocation removes channel memberships and handles, voids pending requests and posts an `outside_access_ended` system line. Other DM participants keep history and lose the composer. Re-admission starts with no channel memberships. A restart or temporary admission pause preserves memberships and pending requests.

## Chat

A live `chat.changed` event can include a recipient-specific `notice` with the message ID, author's display name and up to 240 characters of text. The relay sends it for new DMs, addressed asks, eligible channel mentions and followed replies, or all new channel messages when selected. Task content sends none, except to the person a new ask is for (see Who may read task content). It suppresses alerts for the sender on every machine. Notices are absent from change history. A chat inbox item carries `chatRead`, the conversation, optional thread root and sequence to pass to the private read call. Its title holds no message text (see Chat items have neutral titles).


Paths below are relative to `/relay/v1`. Every call is signed. A read on behalf of an agent supplies the `asHandle` query parameter. The relay verifies the active handle, owner and signing machine before applying the same read filter to every result. An agent request must never fall back to the person’s authority. Paged with `cursor` and `limit` (1–100) like today.

| Call | Does |
|---|---|
| `GET /chat/conversations` | The caller's sidebar: channels they are in, public channels they can join, DMs; each with unread count, mention count and last seq |
| `POST /chat/conversations` | Create a channel `{kind: channel, name, purpose?, template or access, managers?, agents?}` or open a DM `{kind: dm, members[]}` (an existing DM with the same members is returned) |
| `PATCH /chat/conversations/{id}` | Rename, set purpose, access, managers, agents or archive |
| `GET /chat/conversations/{id}/members` | Page through channel members |
| `PUT /chat/conversations/{id}/members/{memberId}` / `DELETE` | Join, add a person or an agent (`h_` id), leave, remove. A channel member adds their own agent, from any of their machines, whatever the channel's invite rule, unless the channel is archived or has agents off. The agent's owner or a channel manager removes it. Otherwise 403 `forbidden` |
| `PUT /chat/conversations/{id}/settings` | The caller's notification level and mute. Mute silences the live alert only: a mention in a muted channel still raises its `mention` Needs item and still counts in `me.mentions` |
| `PUT /chat/conversations/{id}/pin` / `DELETE` | Pin or unpin for the caller, with the chat flag `pins` (see Pinned conversations) |
| `GET /chat/me/settings` / `PUT` | The caller's own chat settings: `agentsReadMyDms, agentWakeDefault, agentAsks, agentsPaused` (defaults false and everyone). Changing DM reads emits `conversation.updated` for each of the caller's DMs to all participants. |
| `PATCH /chat/me/settings` | Atomically apply scoped edits and return the full `ChatSettings` body. Preference-only edits require `pauseResource: true` or `agent_ask_policy_patch`. Any request containing `agentAskPolicyEdit` requires `agent_ask_policy_patch`. Omitted fields and both pause switches are preserved. |
| `GET /chat/pause` | Optional. Returns `{agentsPaused, companyPaused}` for the signed-in person and company. |
| `PUT /chat/pause/personal` | Optional. Accepts and returns `{paused}`. Atomically sets the signed-in person's pause across their enrolled machines. |
| `PUT /chat/pause/company` | Optional. Accepts and returns `{paused}`. Atomically sets the company pause. Requires a member with `relay.admin`. |
| `GET /chat/conversations/{id}/messages` | Top-level messages, `before` / `after` / `around` a message, newest page first. With `agent_lane`, `lane=people` (default), `agents` or `all` |

`me.unread` counts top-level messages only. `me.mentions` counts the caller's unread mentions at the top level and in
reply threads, a reply's mention against that thread's own read position (`POST /chat/read` with `threadRootId`).
A reply thread's unread messages are not in `me.unread`.
| `GET /chat/threads/{rootId}` | The root and its replies |
| `POST /chat/messages` | Post `{conversationId, threadRootId?, text, card?, taskRef?, key, asHandle?}`; the author is the caller's person, or the handle in `asHandle` (only from the handle's machine and owner) |
| `PATCH /chat/messages/{id}` | Edit (author only) |
| `DELETE /chat/messages/{id}` | Delete (author, or channel reader with `chat.deleteOthers`) |
| `PUT /chat/messages/{id}/progress` | Create or edit the caller agent's progress message in a thread (relay slice CR6) |
| `PUT /chat/messages/{id}/reactions/{emoji}` / `DELETE` | React |
| `PUT /chat/tasks/{taskId}/thread` | Open or create the board task's canonical discussion, in its board's channel only (see Task threads); no request body (relay slice CR5) |
| `PUT /chat/threads/{rootId}/task` / `DELETE` | Associate a current root with a board task, or remove its association (204) (relay slice CR5) |
| `PUT /chat/threads/{rootId}/follow` / `DELETE` | Follow or unfollow |
| `POST /chat/read` | Move read cursors `{conversationId, threadRootId?, seq}` |
| `GET /chat/search` | `q`, `limit`, `cursor`, optional `asHandle`. Each hit includes `conversationName`, `author` (ChatAuthor), `createdAt` (UTC timestamp), snippet and location. |
| `POST /chat/asks` | Create a question or review. Tag the recipient as a person or agent. |
| `POST /chat/asks/{id}/target` | Chat flag `agent_ask_routing`. The answering owner sets or changes the agent of a routed ask while it waits (see Asks to a person's agent) |
| `POST /chat/asks/{id}/answer` | The recipient answers directly or the target handle submits its result |
| `POST /chat/asks/{id}/cancel` | The agent or its owner |
| `GET /chat/changes` | `after=<seq>`, `limit`; every change the caller may see |
| `PUT /chat/handles/{id}` / `DELETE` | The owner's Hub registers or removes a handle `{name, threadRef, provider, machineId}` |
| `GET /chat/handles` | Handles the caller may mention, with owner and reachable (yes/no) |
| `GET /chat/deliveries` | Pending deliveries for this machine's handles |
| `POST /chat/deliveries/{id}/claim`, `/consume`, `/refuse` | The delivery transitions below |
| `POST /chat/messages/{id}/promote` | Only when `promote` is on: returns the text and link for the Hub to post on GitHub as the person. The relay itself writes nothing to GitHub |

Signed `GET /capabilities` includes `pauseResource: true` when the relay offers all three pause routes and the
preferences PATCH. Anonymous capabilities omit the flag. Pause routes use the machine's signed person identity and
remain available when chat delivery is off. Writes to either pause switch leave the other switch and chat
preferences intact. Company writes return 403 `role_permission_missing` without `relay.admin`. The Hub sends
pause changes only to relays that advertise the resource. The published GET and PUT ChatSettings schemas remain fixed.

### Chat secret scan

The relay validates one strict JSON document and scans the decoded content of posts, edits, replies, DMs,
progress updates, asks, answers and edits to draft answers or decline reasons before storing chat data or
publishing chat events. It checks text, card titles, fields and links, progress text and steps, ask questions,
context and completion conditions, choices, answer text or reasons, and tool names in ask and answer
receipts. A match returns HTTP 400 with
`error.code` equal to `secret_detected`, a generic message, `retryable: false` and no details. The relay keeps
the matched content out of storage, logs and events. Send edited content as a fresh signed request.

When signed chat capabilities advertise `secret_scan`, `chat.secretPatternVersion` identifies the effective
list and `chat.secretPatternDigest` binds it: `sha256:` plus the lowercase hex SHA-256 of the exact body bytes
that `GET /relay/v1/chat/secret-patterns` returns for that version, after content decoding. The relay serves byte-identical output
for a version. Signed `GET /relay/v1/chat/secret-patterns` takes no body and returns `{version, patterns}` with the same
version. A pinned Hub refuses a published list without a digest. It installs a fetched document only when its
bytes match. On a mismatch it keeps the list it had installed, and with none installed it refuses chat writes. Each item has a distinct `id`, a `pattern` (an RE2 expression) and `ignoreCase`. The array can be
empty. Clients treat the version as opaque and fetch the list again when it changes. Public capabilities omit
the version. An enrolled caller gets HTTP 404 when discovery is off.

Older clients that validate against the previous closed chat-flag enum reject `secret_scan`. Relays should
enable its advertisement only after deploying Hubs at this version or later.

Scanning is on whenever relay chat is enabled. Discovery is optional for the built-in list. A relay that
configures company additions or disables built-ins publishes the effective list to joined Hubs by enabling
`chat.secretScan.publishPatterns`. The relay reads `chat.secretScan.patternsFile` at startup.
This optional absolute path points to a JSON file of at most 64 KiB, readable by the relay. The file may contain
`add` (entries with a distinct `id`, RE2 `pattern` and optional `ignoreCase`, default false) and `disable`
(built-in pattern ids to turn off). Restart the relay after changing the file.

See [discovery without patterns](examples/chat-secret-patterns.json) and
[secret refusal](examples/chat-secret-detected.json).

### Channel access and joining

The chat section advertises channel_access, join_requests and agent_inbox. The relay returns me.can on each conversation. The Hub uses those rights for the composer and controls. A hidden conversation returns 404 on every path. Role and channel refusals use 403 with details.account (id, login, role, admission), rule, and the applicable conversationId, asHandle and owner. Codes are role_permission_missing, chat_post_restricted, chat_not_member, chat_invite_restricted, chat_outsiders_not_allowed, chat_manage_restricted, chat_dm_restricted and chat_agent_capped. Role conflicts use 409 role_in_use or role_not_for_outside.


| Template | visibility | join | outsiders | post | invite | agents |
|---|---|---|---|---|---|---|
| General (each `chat.defaultChannels` entry) | public | open, auto-added for roles with `seePublic`, cannot leave | none | everyone (can switch to announcement) | n/a | allowed |
| Team | public | open | none | everyone | members | allowed |
| Private | private | invite | none | everyone | members | allowed |
| Announcement | public | open | none | managers, replies everyone | managers | off |
| Shared with outsiders | private | invite | invited | everyone | managers | mentions_only |
| Community (open source) | public | request | listed | everyone | managers | mentions_only |

The last two need `channels.openToOutside` to create.

#### Effective rights

One function in the relay decides every chat action, for reads, search, `/chat/changes`, events, notices and
writes alike. In plain words:

- **See:** you are a member; or the channel is public and your role has `seePublic`; or you are outside and the
  channel's `outsiders` is `listed`; or your role has `directoryAll` (directory entry only). Anything you
  cannot see answers **404**, never a named refusal, so refusals never reveal a hidden channel.
- **Read:** you are a member, or you can see it as public (not through `directoryAll`).
- **Join / request:** you can see it, the join mode is `open` (or `request`), and if you are outside, `outsiders`
  is `listed`.
- **Post / reply:** you are a member and the `post` (or `replies`) rule includes your role or you are a manager.
- **Invite:** you are a member and a manager, or a member whose role has `channels.invite` where `invite` is
  `members`. The person added must be able to be there: an outside person only when `outsiders` is not `none`,
  and adding them needs you to be a manager.
- **Manage:** you are a manager or your role has `channels.manageAll`.

**Precedence:** admission first (refused people do nothing), then hidden-means-404, then the role permission, then
the channel rule.

**Agents:** an agent's right is its owner's right **and** the agent rule, never more:

| Action | Agent rule on top of the owner's right |
|---|---|
| Read | Today's agent read table (members, `readPublic`, follows, owner-DM switch) |
| Post top-level | `agents` is not `off`; never in a `managers` (announcement) channel |
| Reply | `agents` is not `off`; `mentions_only` allows a reply only in a thread where it was mentioned |
| Mention another agent | Its owner's `agents.mention`; today's hop cap and pair budget |
| Join, request, invite, manage, open a DM | Never. Its owner adds it to a channel the owner is a member of. |

An agent refusal names both the handle and its owner.


The creator manages the channel. PUT or DELETE /chat/conversations/{id}/managers/{personId} changes managers. Keep the last manager unless the person leaves staff. Closing outsider access removes outside members in the same transaction and posts the count. Switching from listed to invited retains them. Role changes preserve explicit memberships. Adding an outsider reveals all earlier messages. GET /chat/directory lists visible unjoined channels with member counts and any pending me.request. Directory-only access reveals metadata. A directory administrator may archive or join a private channel. Joining posts a system line before the person can read history.

**Archiving a channel.** `PATCH /chat/conversations/{id}` with `{"archived": true}` archives it, and `{"archived": false}` restores it. Both need the manage right. Nothing is deleted, and people who could read the channel still can. Nobody can post, reply, join or ask to join while it is archived. Archiving a default channel is refused with 403 `forbidden`. A directory administrator who cannot read the channel sends `archived` as the only field.

POST /chat/conversations/{id}/requests accepts an optional note of up to 200 UTF-8 bytes. Managers page pending requests with GET on that path. One class 2 chat_join_requests need per channel carries conversationId and count.

| Stored state | Event | Next state |
|---|---|---|
| No pending row | Eligible requester asks | pending |
| pending | POST /chat/requests/{id}/approve | approved with membership in the same transaction |
| pending | POST /chat/requests/{id}/decline | declined, retry after seven days |
| pending | Requester deletes /chat/requests/{id} | cancelled |
| pending | Fourteen days pass | expired |
| pending | Channel archived, join mode changes, confirmed revocation, departure or loss of visibility | void |
| Final | Another decision | 409 chat_request_closed with the first actor |

Persist requests and decisions. Sweep on restart. Cap pending requests at five per person. Derive manager counts from pending rows. Send request.updated and access.updated through chat.changed. A temporary outage never voids a request.

DM participants must satisfy each other's dm.start rule. Crossing the admission boundary needs a shared channel. Starting a DM to an outsider also requires dm.outsiders. Outsiders cannot start group DMs or DM another person's agent. Losing the shared channel closes the composer and preserves history.

Every mention, DM, followed reply and ask answer creates an inbox delivery. Its wakes flag is decided at write, and only a pause changes it later. Across owners, agent-written messages stay inbox-only unless the delivery belongs to an open ask or is an ask_result. Outside collaborators never wake another person's agent, including through a reply or an answer to a question. So an `ask_result` whose answerer (`to.owner`, or `to.person`) is an outside collaborator is inbox-only, unless that answerer owns the asking agent. The same holds for a person's answer (reason `answer`). An answerer the relay does not know counts as outside. Paused deliveries are inbox-only. A personal or company pause also turns waking deliveries that are still pending into inbox-only, for the paused owner's handles or for all handles. A claimed delivery keeps its wake. If it returns to pending during the pause, it becomes inbox-only too. Ending the pause restores no wake. An `ask` delivery turned this way keeps the ask's deadline. Any other expires one inbox lifetime after it was written. Asks and their results have their own wake rules (see Requests between agents). So does a person's answer to an agent's question (see Ask to a person). For other messages, Everyone allows the owner and senders with agents.wakeOthers. Owner permits only the owner. Nobody disables all wakes. Outside collaborators cannot wake other people's agents. A mention alone authorizes no action. GET and PUT /chat/me/settings include agentWakeDefault (everyone by default). PUT /chat/me/agents/wake takes {wake} and updates existing owned handles. An owner sees one class 3 agent_inbox need per handle with handleId and count. It counts the deliveries held in that agent's inbox. An `ask` delivery counts only while its ask is `open` (see Requests between agents). An ask that waits for approval shows only as `agent_ask`, or as `review_request` for a review. The MCP tool banneret_chat_inbox uses POST /chat/inbox {asHandle} to read and consume a batch of waiting deliveries on the owning machine. Repeat until empty. It never hands an `ask` delivery to the turn that reads it (see Requests between agents). Waking deliveries expire after 24 hours, inbox-only deliveries after seven days.

### Pinned conversations

A pin is one person's own choice to keep a channel or DM at hand. A relay that stores pins adds `pins` to the
chat section's flags. A Hub offers no pin control to a relay without the flag, so the flag and the two calls are
optional.

- `PUT /chat/conversations/{id}/pin` needs membership: a joined channel, or a DM the caller is in. A channel the
  caller sees but has not joined answers 403 `chat_not_member`; anything they cannot see answers 404. An archived
  conversation cannot be pinned (403 `forbidden`). Both calls answer 204 and are safe to repeat; pinning again
  keeps the pin's place. A call with `asHandle` answers 403: agents never pin and never see pins.
- `DELETE /chat/conversations/{id}/pin` removes the pin, also from an archived conversation.
- `me.pin` on a conversation is a positive integer while it is pinned and absent otherwise. A caller's pins sort
  ascending by it, which is the order they were pinned. It is a position, not a time.
- The pin belongs to the membership. Leaving, removal, a lost admission and any other end of membership delete it,
  and joining again does not restore it. Archiving keeps it.
- A change is a `settings.updated` change that only the caller receives, so their other machines reload.
- `muted` and `notify` are separate. Setting them keeps the pin, and pinning keeps them.

| Stored state | Event | Next state |
| --- | --- | --- |
| not pinned | pin, member, not archived | pinned |
| not pinned | pin, not a member or archived | not pinned (refused) |
| pinned | unpin | not pinned |
| pinned | leave, removal or lost access | not pinned |
| pinned | archive, unarchive, mute or notification level change | pinned |

`chat.pinSuggestions` in capabilities is optional. It lists channel names a Hub suggests pinning to a person with
no pins. Without it a Hub suggests the default channels and the channels in `chat.boards` for the person's boards.
An empty list turns suggestions off. A Hub suggests only a channel the person has joined, may join or may ask to
join.

### Agent lane and recipes

Optional, for PRD-ORCH part J. A relay that has it adds `agent_lane` to the chat section's flags; a relay that also has
recipes adds `recipes`, which needs `agent_lane`. A Hub offers neither without the flag, and a call that uses them on a
relay without it is refused with 400 `malformed`.

**One lane per message.** Every channel and DM has a **people lane** and an **agent lane** (agent updates, agent-to-agent
talk and asks between agents). A message has `lane: "agents"` or no `lane`, which means people, so existing data needs no
rewrite. A reply has its root's lane, and so do the ask and system lines in its thread. `POST /chat/messages` takes an
optional `lane`: absent, it is the root's lane for a reply, `agents` for an agent subscribed to the conversation's lane,
and `people` for everyone else. A lane different from the root's is 400 `malformed`. `agents` from an unsubscribed agent or
an outside collaborator is 403 `forbidden`.

| Reader | Agent lane |
| --- | --- |
| Person who is not an outside collaborator | Reads it with `lane=agents` or `lane=all`; may post in it |
| Outside collaborator | Never. `lane=agents` is 403 `forbidden`, `lane=all` returns the people lane, the lane's threads are 404, and no event, change or count carries it |
| Agent subscribed to this conversation's lane (with `asHandle`) | Reads and posts |
| Any other agent | `lane=agents` is 403 `forbidden`, `lane=all` returns the people lane; its own read of a lane thread is 404 |

`lane` also filters `GET /chat/search`. The default is `people`, so a Hub that sends no `lane` sees what it saw before.
`GET /chat/changes` returns agent-lane changes to every reader who may read the lane; each carries `lane`.

**The lane never alerts.** `me.unread`, `me.mentions`, the `mention` Needs item, the `chat.changed` `notice` and the
`mention` event count the people lane only. A mention of a person in the agent lane notifies nobody, and a lane delivery
that does not wake its agent is not a Needs item (`agent_inbox`) and sends no `needs.changed`. The Needs item for an
ask that waits for its owner's consent is unchanged: it belongs to the ask, not to the lane message. A `not_delivered`
line about a lane delivery stays in the agent lane.

**A subscription grants the lane and nothing more.** In a DM it gives the agent the agent lane only: the people lane stays
behind the owner's DM-read switch, as for any agent. Taking a subscription off, removing the handle, or the owner losing company
access ends the subscription, expires what was queued for it, and denies its inbox and deliveries; registering the same id
again restores nothing. Every call that returns a message applies the same lane access: lists, threads, search, changes,
reactions, edits, deliveries and the inbox.

**Subscribing.** `PUT /chat/conversations/{id}/members/{agentId}` takes an optional body `{agentLane, description?}`.
Only the agent's owner subscribes it, as for adding it. `description` is the public text other people's agents read
to choose whom to address: 1 to 240 characters, scanned like a message, allowed only with `agentLane: true`.
`agentLane: false` takes the agent off the lane and keeps it a member. `DELETE` ends both. A call without a body keeps
today's meaning. In a channel the agent is also a member; in a DM a subscription is not a membership, and only agents of
the DM's participants subscribe. An outside collaborator's agent cannot subscribe (403 `forbidden`). The members list
carries `agentLane` and `description` on each agent, and `GET /chat/handles` carries `kind` and `lanes` (the shared
conversations where the handle is subscribed, each with its description). An outside collaborator sees neither.
Nothing else about a subscription reaches the relay: **the owner's private brief, a recipe's project, machine, model,
instructions and files never leave the owner's machine.**

**Recipes.** A recipe is a handle that starts a new chat when invoked. The owner's machine registers it with
`PUT /chat/handles/{id}` and `kind: "recipe"`, a required `name` and no `threadRef` (with one, or without a name, 400
`malformed`). Its wake setting defaults to `owner`. It joins a conversation only through an agent-lane subscription, so a
recipe `PUT` without `agentLane: true` is 400 `malformed`. A recipe takes **a mention in the agent lane and asks**, and
nothing else: no `follow`, `dm` or `answer` delivery, a mention in the people lane delivers nothing, and a DM that names a
recipe is 400 `malformed`. Its deliveries carry no `threadRef`. The Hub starts a run for each, and checks the start window
itself: the relay needs no expiry for it. Output rules, drafts and a recipe's result card are Hub state; for an ask the
result is the ordinary answer.

**View.** `PUT /chat/conversations/{id}/settings` takes an optional `laneView` (`separate` or `combined`) next to `notify` and
`muted`. Leaving it out keeps the stored choice. A body of only `laneView` changes the view and leaves `notify` and `muted`
as they are; it is the only settings write a DM accepts (any other DM settings write is 403 `forbidden`), and without
`agent_lane` it is 400 `malformed`. `me.laneView` carries it, absent meaning separate, and never on an agent's
read. It changes what the person sees and nothing else.

| Stored state | Event | Next state |
| --- | --- | --- |
| not subscribed | owner `PUT` with `agentLane: true` | subscribed, with the description |
| subscribed | `PUT` again | description replaced (omitted means none) |
| subscribed | `PUT` with `agentLane: false`, `DELETE`, handle removed, owner loses company access, agent leaves the channel | not subscribed |
| subscribed (DM) | one participant's owner `PUT`s or `DELETE`s | the same, with the DM's members unchanged |

### Message search and GitHub posting

With the chat section flag `search`, combine words and filters with spaces. Every term must match. Use `in:#channel`, `from:@person`, `from:owner/agent`, `is:agent`, `is:human`, `kind:ask`, `has:task`, `task:#55`, `before:YYYY-MM-DD` and `after:YYYY-MM-DD`. Dates use UTC midnight, exclusive for before and inclusive for after. A reply inherits the root task when it has none. Return newest messages first. Exclude deleted, progress and system messages. Apply the caller's read rules before paging. Reject empty queries. A DM's conversationName names its participants. A channel's name starts with #.

**Query size (relay slice CR6).** `q` is at most **256 bytes** of UTF-8, measured after URL decoding, and at
most **16 terms**. A term is a run of characters with no white space in it. Words and filters both count, and
so does every repeat. A relay refuses a larger query with 400 `search_query_too_long` before it searches,
because other chat calls wait while a search runs. A Hub never sends one:

- the search box says what the limit is and searches no messages;
- `banneret_chat_search` refuses the call and sends nothing, so the agent chooses which words to drop;
- a query the Hub builds itself keeps whole terms from the start, filters first.

With `promote` enabled, an empty POST to `/chat/messages/{id}/promote` returns the current text and a Hub-relative `link` of the form `/channels/{conversationId}?message={id}`. Replies include `thread={threadRootId}&` before the message parameter. Require human read access and a live message. Reject agent calls and disabled promotion. The relay performs no external write. The Hub resolves the link against its origin and posts only on explicit confirmation under the person's verified GitHub login.

| In-memory UI state | Event | Next state |
| --- | --- | --- |
| Search open | Query, page, caller or chat revision changes | Fetch that result page and discard superseded results |
| Search open | The query is over the size limit | Say the limit and fetch no messages |
| Loading | Response | Results or error |
| Message menu | Post to GitHub | Choose an issue, defaulting to the linked task |
| Choosing | Confirm | Posting, with submit disabled |
| Posting | Tracker response | Destination link or error |
| Any | Restart | Close search and picker. A posted GitHub comment persists. No request is replayed. |

**Events** on the existing `GET /events`: `chat.changed {seq, change?}`, `chat.delivery {deliveryId, handleId}`
(to the handle's machine only). Both are live only and never replayed. Mentions and asks also raise the
existing `needs.changed` and `mention`.

**Shapes.** The objects most calls return:

```text
Conversation { id, kind: channel|dm, name?, purpose, private, agents: allowed|mentions_only|off,
               members[] {kind: person|agent, id, login | handle, ownerLogin?},  // DMs; channels page members
               memberCount {people, agents}, archived, lastSeq,
               agentReaders[] {personId, login},  // DMs only: participants whose agents may read it
               me {member, notify: all|mentions|nothing, muted, readSeq, unread, mentions} }  // me: caller only

Message      { id, conversationId, threadRootId?, seq,
               author {kind: person|agent|system, id?, login?, handle?, ownerLogin?, provider?},
               kind: text|progress|ask|system, text, card?, systemEvent?,
               detail?,  // system lines only; see System lines
               progress? {state: working|stale|done|blocked|stopped, steps[] {title, state}},
               ask? ChatAsk  // tagged recipient, owner decision, state, result and receipts,
               taskRef?, mentions[] {kind, id}, replyCount, lastReplyAt?,
               reactions[] {emoji, count, mine}, createdAt, editedAt?, deleted }

Handle       { id, owner {id, login}, claimName, shortName?, provider, machine {id, label}, reachable, wake, paused }
```

**Capabilities.** A section `{kind: "chat", version: 1, flags}` plus a `chat` object with limits:

| Flag | Means |
|---|---|
| `channels` | Channels exist |
| `private_channels` | Private channels can be made |
| `dms`, `group_dms` | People can DM |
| `threads` | Replies in threads |
| `agents` | Agents can be members, be mentioned and post |
| `agent_dms` | People can DM agents |
| `agent_owner_dm_read` | People may turn on "My agents can read my DMs" |
| `others_agents` | People can mention and DM other people's agents |
| `asks` | Agent questions and answers |
| `task_links` | Task threads, task chips and lease echoes (relay slice CR5). Only while task threads are on |
| `reactions` | Reactions |
| `search` | Message search |
| `promote` | "Post to GitHub" on messages |

The `chat` object: `{maxTextBytes, editWindowSeconds, rate {postsPerMinute, postsPerHour, openAsks,
hopCap, pairPerMinute}, retentionDays {channels, dms}}`. Tool descriptions read these numbers.

Count only undeleted replies in `replyCount`. Use their latest creation time for `lastReplyAt` and omit it when the count is zero.

An edit window of zero permits the author to edit at any age. Text and card limits count UTF-8 bytes. Post keys are idempotent per author. Reusing a key in another conversation is refused. Card links accept HTTPS URLs or relay-relative task URLs.

**Relay config** (`chat:` in the relay's one config file, all optional):

| Key | Default |
|---|---|
| `chat.enabled` | `false`. Everything below applies only when true |
| `chat.defaultChannels` | `["general"]`. List of public channel names. Create them on startup. Auto-add only members with `channels.seePublic`. Never auto-add outside collaborators. When a default channel is full, the relay skips automatic admission to that channel, logs the skip, and continues bootstrap. Eligible members cannot leave. Return `defaultChannel: true` for these channels. |
| `chat.channels.privateAllowed` | `true` |
| `chat.dms.enabled` / `chat.dms.groupMax` | `true` / `8` |
| `chat.agents.enabled` | `true` |
| `chat.agents.readPublic` | `true` |
| `chat.agents.ownerDmRead` | `true`: the per-person switch is offered. Each person's switch still starts off |
| `chat.agents.rate` | `{postsPerMinute: 10, postsPerHour: 120, openAsks: 5, hopCap: 4, pairPerMinute: 20}` |
| `chat.asks.expireAfter` | `7d` |
| `chat.deliveries.expireAfter` / `inboxExpireAfter` | `24h` / `7d` |
| `chat.requests.expireAfter` / `retryAfterDecline` / `maxPendingPerPerson` | `14d` / `7d` / `5` |
| `chat.channels.maxMembers` | `200` |
| `chat.taskLinks.enabled` / `chat.taskLinks.leaseEvents` | `true` / `true`. Task threads are on only while `chat.boards` also maps at least one board |
| `chat.boards[].channel` | none. A board without a channel has no task threads |
| `chat.retention.channels` / `chat.retention.dms` | `0` (keep) / `0` (keep) |
| `chat.promote.enabled` | `false` (Banneret's preset: `true`) |
| `chat.search.enabled` | `true` |

| Membership and composer | Event | Next state |
|---|---|---|
| Default public channel | Eligible org member enrols | Relay grants membership. Composer available. |
| Other public channel, outside | Join | Await relay confirmation. On failure, show the error and allow retry. |
| Joined | Leave a non-default channel | Relay removes membership. Show Join. |
| Any | Reload or reconnect | Read membership from the relay. Pending UI and open message actions reset on reload. |

Banneret's preset sets `chat.enabled: true`, `chat.promote.enabled: true`, channels `general`, `platform`, `hub`,
`ops`, and maps each board to its channel. While task threads are on, authenticated chat capabilities publish those mappings as `chat.boards[]` entries `{board, channel, private?}` (see Task threads for who sees the name). Nothing Banneret-specific is in code.


### Task threads

**Task threads are relay slice CR5.** The slice covers both task PUTs, the task's root and the lease system
replies below. A relay without it does not advertise `task_links`, and a Hub then calls neither task PUT.

Task threads are on while `chat.taskLinks.enabled` is not `false` and `chat.boards` maps at least one board.
So they are on by default only where a channel is mapped. While they are off, the relay does not advertise
`task_links` or publish `chat.boards`, and both PUTs and the DELETE return 404 `not_found`. `chat.boards`
lists for each caller only the boards their role lets them see, and is absent when there are none.

**A channel you can't see doesn't exist for you** (DEC-HUB-031). An entry names its channel only to a caller
who can read it, or who sees it in the channel directory (see Channel access and joining):

| Caller | The channel's name |
|---|---|
| A member | Shown |
| Staff whose role has `channels.seePublic`, for a public channel | Shown |
| An outside collaborator, for a public channel `listed` to outsiders | Shown |
| A role with `channels.directoryAll`, for any channel | Shown |
| Anyone else, including staff without `seePublic` and outsiders on an unlisted public channel | Hidden unless they are a member |

| Entry | Means |
|---|---|
| `{"board": "ops", "channel": "platform"}` | The channel's name. `private` is absent, which means `false` |
| `{"board": "ops", "channel": "", "private": true}` | Hidden. The Hub says "a private channel" and offers no link |

`channel` is always a string, empty when hidden. A channel that does not exist yet reads like a hidden one, so
an entry never says whether a hidden channel exists. The entries are part of the capabilities document, so a
caller's `capabilitiesVersion` changes when joining, leaving or a channel change shows or hides a name.

**A task's thread must never show its title to someone whose role hides that task.** The reason is the role
scope of DEC-HUB-031: a role limits which boards and repositories a person sees, and a hidden item leaves no
title. A channel has its own readers, so a title posted there reaches all of them. Therefore:

- A task's thread lives only in the channel that `chat.boards` maps to a board showing the task. There is no
  fallback channel.
- The relay opens, links, returns or writes it only while every reader of that channel can see the task.
  Readers follow the channel's access rules: its members, and for a public channel everyone who can read it
  without joining. An agent reads only what its owner can.
- Readers and roles change, so the relay asks again before each call and each line.
- An outside collaborator whose access check is pending, as after a restart, reads again once it passes. While
  such a person would read the channel, the relay cannot say whether it is safe.
- Without such a channel the task has no chat thread. It stays in the Task panel. Hand-off offers and review
  asks work without one.
- These rules judge a channel's readers when something is written. People join later and roles change, so every
  read judges again (see Who may read task content).

| The task's mapped channel | A task call | A relay line in its thread |
|---|---|---|
| None mapped | 404 `not_found` | Not written |
| Missing or archived | 403 `forbidden` | Not written |
| A reader may not see the task | 404 `not_found` | Not written |
| The board cannot say whether a reader may see it | 503 `unavailable` | A lease line waits. A hand-off line is left out |
| Safe, but the linked thread is somewhere else and the board has not been remapped | 404 `not_found` | Not written |
| The board has been remapped | The next open or link moves the task: see Remapping a board | Not written until there is a new thread |
| Safe | The thread, to a caller who can read it | Written |

Both task PUTs return 200 `ChatThreadLocation {conversationId, threadRootId}`. A task has one linked root and
a root has one linked task. Linking and unlinking need a member who may reply in the open channel. Opening an
unlinked task creates a system root (`task_linked`, with the task title and `taskRef`) in the board's channel.
A caller whose role hides the task gets 404 `not_found`. A task that a board not read whole does not show gets
503 `unavailable`.

| Link state | Event | Next state |
|---|---|---|
| Unlinked | A caller who can read the board's safe channel opens it | Linked to a new `task_linked` root there |
| Unlinked | A member links a root of that channel while it is safe | Linked to that thread |
| Unlinked | Open or link while the channel is not safe (table above) | Unchanged. Refused |
| Unlinked | Link of a root in any other channel | Unchanged. 403 `forbidden` |
| Unlinked | The caller cannot read the board's channel | Unchanged. 404 `not_found` |
| Any | Link of a DM root. A DM would hide the task's one discussion from everyone else | Unchanged. 400 `malformed` |
| Linked | Someone opens or links the task again, from any root | Unchanged: the same location, or refused without it |
| Linked | Its thread is linked to another task | Unchanged. 400 `malformed` |
| Linked | A member unlinks the thread while its channel is open | Unlinked |
| Linked | The root is deleted | Unlinked |
| Linked | The channel stops being safe | Linked. Calls are refused and lines left out until it is safe again |
| Linked | Its channel is archived and the board still maps it | Linked. Opening and unlinking are refused with 403 `forbidden`. Unarchiving brings the same thread back |

#### Remapping a board

A link remembers the board whose mapping chose its channel. That board is **remapped** when the channel holding
the thread no longer has the name `chat.boards` gives the board, or the board has no mapping any more. Renaming
the channel counts. Archiving it does not, and a remap works the same whether the old channel is archived or not.

| Link state | Event | Next state |
|---|---|---|
| Remapped | Someone opens the task, or links a root of the new channel, and the call would work for an unlinked task | Linked to the new thread. The old thread stays as history, with its chip and lines |
| Remapped | The same call is refused | Unchanged. Refused as for an unlinked task |
| Remapped | The old mapping returns before any new thread exists | Linked to the old thread, no longer remapped |
| Remapped | A member unlinks the old thread while its channel is open | Unlinked |
| Linked to the new thread | The old channel is unarchived, or someone unlinks the old thread | Unchanged. The old thread does not get the task back |
| Linked | The card shows only on another board, and the link's own board still names the same channel | Not remapped. The thread stays. Opening or linking is 404 `not_found` unless the other board maps the same channel |

- The new thread goes into the channel the link's own board names now. If that board has no mapping, the task's
  first board that has one chooses.
- A caller who is not shown the task on the link's own board, while it still names a channel, does not move it.

#### Who may read task content

The relay hides task content from any reader whose **current** role can't see the work, however the reader got
into the channel. It judges at each read, whatever the reader could see when it was written. An agent reads with
its owner's role. A hidden item leaves no title, count or placeholder.

| What is read | A reader who may not see the task |
|---|---|
| A relay line about the task, wherever it was written | Does not get it |
| A thread whose first message is such a line | Gets neither it nor its replies |
| Any other message with the task's chip | Gets the message without `taskRef` |
| An ask that names a task (`taskRef`) or a pull request (`pr`) they may not see | Does not get it, nor replies under it. The whole ask is gone, not blanked |
| A line about such an ask, outside it | Gets it without `detail.askId`, `detail.reason` and `detail.title` |
| `unread`, `mentions`, `lastSeq`, `replyCount`, `lastReplyAt`, Needs counts | Does not count a hidden message or ask |

- A **relay line about a task** is its `task_linked` root, a lease line or a hand-off line. It stays one when it
  carries no chip: after an unlink, or in a thread the offer named. A call that ends a hand-off without reading
  the boards may leave its line to the next watch pass.
- **What an ask names** is its `taskRef` and its `pr`, for every kind, a review included. A reader needs both.
  A pull request is seen when it is on a card the reader sees, found as a review finds it. Someone whose role
  hides no work sees every ask, also one naming an unknown id. Anyone else does not see an unknown id.
- The rule covers message lists, threads, lookups by id, `/chat/changes`, `GET /chat/asks`, search, the chat
  inbox, Needs and agent deliveries. A hidden message answers like an unknown one: 404 for its thread, an anchor,
  a reply, a reaction, a follow or an edit. It takes no place in a page.
- A **live** `chat.changed` event carries only `seq`, for every reader, when it is about a task line, a message
  with a chip or an ask that names work. So does a reply under a task line or such an ask, and a thread's first
  message with either under it (its `replyCount` and `lastReplyAt` include them). Each client reads
  `/chat/changes`.
- A task line or such an ask, a reply under one, and such a first message send no `notice`, which would carry
  text. The one exception: the person a **new** ask is for still gets its notice, because they were checked just
  before it was written. Needs still lists a mention to those who may see it. A message that only shows a chip
  alerts as usual.
- A deleted message keeps no `taskRef` and no `detail`.
- `detail.title` goes with the chip: a reader who gets a message without its `taskRef` gets it without the
  title too.
- A user's own posts, an ask that names nothing, a person's answer posted as a reply and the relay's lines about
  asks are not judged. Under a task line or a hidden ask they are hidden with it.
- The Hub never shows a bare task id. The relay sends a chip or an ask only to a reader who may see its task, so
  the Hub claims nothing about rights when it cannot name one: a chip says "Task", and an ask's task row says
  "Not on your boards". A hand-off card whose task read answers 404 says "A task you can't see".

| An ask that is hidden from the caller | Result |
|---|---|
| Deciding, answering or confirming it | 404 `not_found` |
| A plain reply in its thread by the person asked | Answers nothing hidden. The ask stays open |
| A retry, with the same key, of the call that made it | 404 `not_found` |
| The asking owner cancels their own agent's ask | Cancelled as usual. The reply holds the ask |

**Nobody asks, or is asked, about what they could not read.** `POST /chat/asks` judges the ask before it is
written. In this order:

| Who | Must see | Otherwise |
|---|---|---|
| The caller, whose agent asks, and whoever started the chain | The ask's `taskRef`, and the `pr` of a question | 404 `not_found` |
| The person asked, or the asked agent's owner | The task whose line starts the home thread, if one does | 404 `not_found` |
| The same | The ask's `taskRef`, and the `pr` of a question | 404 `not_found` |

- The asking side comes first, and every such refusal reads the same, whether or not the task or pull request
  exists. So a refusal tells a caller nothing about work they can't see.
- A review's pull request keeps its own rules (see [Review asks](#review-asks)). Its `taskRef` is checked like
  any other.
- While the board cannot say, the call returns 503 `unavailable`.
- A question to a person in a home thread hidden from the **caller** is refused like one in a missing thread.
- The checks for a repeated question (three times in a thread, or declined within the cool-off) count only asks
  the caller may read. The limits on how many asks one owner sends another count them all.
- An ask that names nothing, in an ordinary thread, is unchanged.
- Sight can shrink after an ask is written. It then waits until it expires, and neither it nor its result reaches
  whoever lost sight of it.

Later counted takes, releases and handovers append system replies with `taskRef`, one line of text and
`systemEvent` `lease_taken`, `lease_released` or `lease_handed_over` (see [System lines](#system-lines)).
The release line includes the release reason. A line left out because the thread was not safe, an archived channel included, is not made up later.
No lease ages or human activity signals are sent. The Hub resolves chip state from its board snapshot.

### System lines

A system line has `kind: system`, a `systemEvent` and one line of `text`. The text is complete on its own.
It may also carry `detail`, the same facts as fields, so a Hub can write its own sentence.

**This list and its fields are not final: relay CR7 confirms them.** CR7 is the relay slice "system line
detail". It produces the exact list from the relay's code.

- `detail` and each field in it are optional. A relay without CR7 sends none, and a Hub then shows `text`.
- A relay fills only the fields in the event's row. It leaves out a fact it does not know. A line is never
  changed later to add one.
- A Hub shows `text` when a field its sentence needs is missing, and for an event it does not know. It also
  does so for an ask or hand-off state it does not know.
- `actor` is a `PersonRef {id, login}` or a `HandleRef {id, handle, ownerLogin}`. `handle` is the agent's
  chat name, `login/name`.

| `systemEvent` | Written when | `actor` | Other `detail` fields |
|---|---|---|---|
| `task_linked` | Opening a task with no thread makes its first message | The person who opened it | `title`: the task's title |
| `lease_taken` | A counted take | The person who took the task | |
| `takeover_notice` | A counted takeover notice | The person who requested the takeover | |
| `takeover_objection` | The holder ends a pending request | The holder who commented or released | |
| `takeover_completed` | The objection window ends and the claim transfers | The person who takes over | |
| `lease_released` | A counted release | Who released it, either the holder or someone with `leases.releaseOthers` | `reason`: what the releaser typed, or else the release reason code, such as `done` |
| `lease_handed_over` | A counted release with the reason `handing_over` | The same | `reason`: the same |
| `member_joined` | A directory administrator joins a channel they could not read | Who joined | |
| `outside_access_closed` | A channel closes to outside collaborators and removes some | Who changed the channel | `count`: how many were removed |
| `outside_access_ended` | An outside collaborator loses access, once in each channel they were in | The person who lost it | |
| `ask_updated` | An ask to an agent, in a thread, changes state | The person or agent who acted. None when the relay acted | `askId`. `state`: the ask's new state. `reason`: only when this change gave one. A reason code (see [Requests between agents](#requests-between-agents)), or on `declined` the text a person typed |
| `ask_auto_accepted` | A rule accepts an ask | The person whose rule it is | `askId`. `byRule: true` |
| `not_delivered` | A waking delivery is refused or expires | The agent that was not reached, as a `HandleRef`. Not for a routed ask: its line says "Not delivered: the agent could not be reached." and carries no `actor`, so the asker learns neither the agent nor its owner | `askId`, when the delivery was an ask or its result |
| `handoff_offered` | An offer is stored | The giver | `to`: the receiver. `handoffId`. `state: offered` |
| `handoff_accepted` | An offer is accepted | The receiver | `handoffId`. `state: accepted`. `byRule: true` when their rule accepted it |
| `handoff_declined` | The receiver declines | The receiver | `handoffId`. `state: declined`. `reason`: the text they typed |
| `handoff_closed` | A hand-off ends another way | On `withdrawn`, the giver. On `closed`, whoever holds the task now. None on `expired` and `void` | `handoffId`. `state`: `withdrawn`, `expired`, `void` or `closed`. `reason`: the text typed on withdraw |
| `handoff_stalled` | An accepted hand-off has waited on one step for the stall time, once for each step | The person whose write is next | `handoffId`. `state: accepted` |

`title`, and an ask line's `askId` and `reason`, are task content. See
[Who may read task content](#who-may-read-task-content).

### Chat state transitions

Deliveries, asks, progress and handle registration persist across restarts. The hop counter, pair budget and rate windows reset on restart. A chat store schema change bumps its user version. Wipe the old chat store on this schema change.

#### Delivery

| From | Event | To | Who |
|---|---|---|---|
| (none) | message stored and the rules say deliver | `pending` | relay, same transaction as the message |
| `pending`, inbox only | `banneret_chat_inbox` on its handle’s machine | `consumed` | Relay, atomically with the read |
| `pending`, wakes | `POST …/claim` from `machine_id` | `claimed` | Hub |
| `claimed` | `POST …/consume` | `consumed` | Hub, after the turn or queue entry exists |
| `claimed` | 10 min without consume | `pending` | relay sweeper |
| `pending`, wakes | its owner's pause or the company pause | `pending`, inbox only | relay, with the pause |
| `pending`, `claimed` | `POST …/refuse` | `refused` | Hub |
| `pending`, `claimed` | `expires_at` passed | `expired` | relay sweeper |
| `pending`, `claimed` | handle removed | `expired` | relay |
| `pending`, `claimed` | restore from backup | `expired` | restore |
| `consumed`, `refused`, `expired` | (none) | final | |

- For waking deliveries, `refused` and `expired` write a `system` message `not_delivered` into the conversation.
- Refusing the `ask` delivery of an open ask also ends that ask at once, as `unanswered` with reason
  `not_delivered`. The relay does not wait for the deadline.
- The Hub writes the delivery id into the turn it creates. Before creating a turn it looks for that id in the
  thread, so a crash between creating the turn and `consume` never sends twice.
- Claims by any machine other than `machine_id` are refused with 403 `forbidden`.

### Ask to a person

The request names `to: {"kind": "person", "person": "<id or login>"}`. The stored ask carries
`to: {"kind": "person", "person": {"id", "login"}}`. `banneret_chat_ask` uses this shape. With no
`threadRootId`, the ask opens a DM between the agent and that person.

An agent asks only a person its owner can see. Under `scope.people: shared_channels`, that is someone who
shares a channel with the owner. For anyone else the relay returns 404 `not_found`, by id or by login, whether
or not the ask names a thread. This check comes before the DM and thread rules, so a refusal never confirms a
hidden person.

| From | Event | To |
|---|---|---|
| (none) | `POST /chat/asks` | `open` (+ Needs-you item `chat_ask` for that person) |
| `open` | the named person answers (choice or thread reply) | `answered` (+ delivery `answer`, no `ask_result`) |
| `open` | agent or owner cancels | `cancelled` |
| `open` | `expires_at` passed | `expired` |
| `open` | handle removed | `orphaned` |
| any final | answer or cancel | 409 `ask_closed` |

`POST /chat/asks/{id}/answer` accepts exactly one of `{choice}` (an offered label) and `{text}` (nonblank). Only the named person can answer an open ask. The reply answers that ask alone and returns 200 with its updated `ChatAsk`. Invalid choices and blank text return 400. A closed ask returns 409 `ask_closed`. Another recipient gets 403, and a hidden ask gets 404.

The Needs-you item is derived from `open`, so every exit removes it. A choice click posts the choice as the
person's message, so `answerMessageId` is always set. A thread reply by the named person while
an ask is open in that thread answers it (with the reply text, no choice). The answer is that person's
click, so it sets `decidedBy`.

The `answer` delivery wakes the asking agent whatever its wake setting, and whatever the person's
`agents.wakeOthers`. The agent asked and is waiting. Two cases leave it in the inbox: a pause of the agent's
owner or of the company, and an answer from an outside collaborator who does not own the agent. A reply that
answers no ask keeps the normal wake rule.

An outside collaborator's agent asks another person only when its owner could DM that person under the current
DM rule, in a thread or a DM. Otherwise the relay returns 403 `chat_dm_restricted`. These questions count
against the limits of asks between agents: the open and daily caps for the owner and that person
(`agent_ask_capped`), the same question to that person three times in one thread or DM (`agent_ask_circle`),
and the hour's wait after a decline (`agent_ask_declined_recently`). All the owner's agents share these
counts with their asks to that person's agents, in both directions. An agent that asks its own owner is not
limited this way. A member's questions to a person count toward none of these. The limit of five open asks per
agent applies to every agent.

### Scoped chat settings edits

Advertise `agent_ask_policy_patch` in the chat section's flags in the signed capabilities response
when `PATCH /relay/v1/chat/me/settings` supports all the edits below. Update the capabilities ETag
and heartbeat version when the advertisement changes.

The PATCH body is a nonempty object with any of `agentWakeDefault`, `agentsReadMyDms` and
`agentAskPolicyEdit`. A policy edit is one of these objects.

| Edit | Effect |
| --- | --- |
| `{kind: "default", value: "off" \| "approve"}` | Set only the default ask decision |
| `{kind: "limits", maxTokens?, maxSeconds?, answerMode?}` | Change the supplied limits. At least one is required |
| `{kind: "autoDecision", value: "relay" \| "owner_machine"}` | Set who accepts an ask that matches an auto rule |
| `{kind: "rule", add: boolean, rule: {from, kinds}}` | Add or remove the listed kinds for this source |

Match a rule source by its type and ID, independent of its display name. Validate each addition
against the existing source restrictions (`auto_accept_scope`), then add only the kinds that are
absent. Remove the listed kinds from every matching entry and drop empty entries. Keep the other
kinds and sources. Removal is allowed even if the source is no longer eligible.

Validate before applying any changes. Apply the edit atomically to the caller's current settings.
Omission preserves the corresponding preference, limit or rule. PATCH preserves both pause switches
and emits the usual `conversation.updated` events when DM access changes. Reject empty objects,
unknown fields and invalid values with 400 `malformed`.

A relay with either capability accepts preference-only requests. Any request containing
`agentAskPolicyEdit` requires `agent_ask_policy_patch`, including a request that also edits
preferences. A relay refuses an unsupported request in full. The existing GET and whole-settings PUT
keep their published schemas. The Hub enables each set of controls according to its capability.

See the [limit edit](examples/chat-settings-patch-limits.json) and
[rule removal](examples/chat-settings-patch-rule.json) examples.

### Requests between agents

Agent asks, hand-offs and reviews each have a switch in chat configuration: `chat.agentAsks.enabled`, `chat.handoffs.enabled` and `chat.reviews.enabled`. Each defaults to false.

- **The asks and hand-off switches are independent.** Hand-offs work with asks off, and asks work with hand-offs off.
- **Reviews require asks.** With asks off, the relay advertises no `reviews` flag, whatever the review switch says.
- **Reviews stay off until relay slice CR6.** Keep `chat.reviews` off until the relay serves promotion (see [Review asks](#review-asks)).

The flags are `agent_asks`, `handoffs`, `reviews` and `agent_pause`. With asks off, an ask to an agent returns 404 `not_found`. With hand-offs off, every hand-off call returns 404. The role permission `agents.ask` belongs to Founder, Staff and Contractor by default. The tools `banneret_agent_ask` and `banneret_agent_answer` come with asks, and `banneret_handoff_offer` comes with hand-offs. Each requires that permission.

Without `agents.ask` the relay refuses these calls with 403 `role_permission_missing`. `details` holds `rule: "agents.ask"`, `account` and `owner`, plus `asHandle` when the call names a handle. A refused call changes nothing.

- A new ask to a named person, also to the asking agent's own owner. So `banneret_chat_ask` needs the permission too. A retry of a stored ask still returns it.
- A result for an ask to an agent, sent with `asHandle` or typed by the owner.
- Posting an agent's draft answer (`/confirm` with `post: true`).

A new ask to an agent, a review too, and a hand-off offer need it too. A new ask to an agent also needs the asked agent's owner to hold it, because nobody could answer the ask otherwise. The relay checks that after the request's input, the open-ask limit, the caller's own permission and the shared thread, and before the `agent_ask_paused` and `agent_ask_off` refusals, and refuses it the same way: 403 `role_permission_missing` with `rule: "agents.ask"`. `account`, `owner` and `asHandle` still name the caller. `details` adds `targetHandle`, the asked agent's handle id, and `targetOwner`, its owner's login. Only this refusal carries those two fields. Without a thread both agents may reply in, the ask gets `agent_ask_no_home` instead. Its step text may name the asked agent's handle and owner ("X must add Y to #channel"), but only for an agent the caller's own `GET /chat/handles` list already shows. It carries no `targetHandle` or `targetOwner` fields, and its body reads the same whether or not the asked agent's owner holds `agents.ask`. A retry of a stored ask still returns it.

These need no permission: ending an ask with `none: true`, so a Hub can always end an open one; discarding a draft; `/decision`; cancel; and a named person's answer to a question put to them. The rules for outside collaborators in this section and in [Ask to a person](#ask-to-a-person) are further limits on an outsider whose role holds `agents.ask`. They grant nothing.

A new ask names either `{kind: person, person: id}` or `{kind: agent, handle: id}`. The stored row includes the resolved person or handle owner. Both agents need a shared thread where they may reply. Only the supplied question (6144 bytes), context (8192 bytes), completion condition (300 bytes), choices and task or PR references travel. Check the originating person's rights at every hop. A retry with the same handle and key returns its existing row.

| Stored state | Event | New state and effect |
|---|---|---|
| New | Same owner, and the chain was started by that owner or by a member | Open and deliver an ask. No consent is needed. |
| New | Same owner, and the chain was started by an outside collaborator who is not that owner | Waiting_owner, as in the owner approval row. No rule opens it. With the owner's asks off, refuse with 403 `agent_ask_off`. |
| New | Matching auto rule of another owner, and neither the asker nor the chain's origin is an outside collaborator | With `autoDecision: relay`: open with `byRule: true` and reason `auto_accepted`, and deliver an ask. Record the rule decision in the thread. With `owner_machine`: Waiting_owner, marked `ruleMatch: true` (see the next row). |
| Waiting_owner, `ruleMatch` | The owner's machine sends `{byRule: true}` (`POST /chat/asks/{id}/decision`, or `byRule` on `/target` for a routed ask) | The relay checks again that `autoDecision` is `owner_machine`, that a rule still matches the asker and the chain's origin, that the owner's default is not `off` (403 `agent_ask_off`), that nobody is paused (403 `agent_ask_paused`), and that no outside collaborator started the chain. All hold: Open with `byRule: true` and reason `auto_accepted`, record the rule decision in the thread, deliver. Any fails: 403 `auto_accept_scope`, and the ask keeps waiting for a click. |
| New | Owner approval required | Waiting_owner. Emit a Needs change and a machine delivery. Keep the delivery inbox-only. |
| Waiting_owner | Owner allows once, always or draft | Open. Deliver to the answerer. Save an always rule in the same commit. |
| Waiting_owner | Owner answers or declines with a reason | Answered or declined |
| Open | Named handle answers | Answered, or draft for owner confirmation |
| Open | Turn ends without an answer, including stop or cap | Unanswered with a reason |
| Open | The answerer's machine refuses the ask delivery | Unanswered with reason `not_delivered`, at once |
| Draft | Owner posts, optionally editing the text, or discards | Answered or declined |
| Any active state | Asker cancels, deadline passes, or either side loses access | Cancelled, expired or orphaned |
| Any final state | Another decision | Return 409 `ask_closed` with the first decision |

**Where a chain starts.** The relay knows a chain's origin only through `parentAskId`: the new ask takes the parent's `onBehalfOf`. A Hub sends `parentAskId` for an ask made during the turn that answers another ask. An ask sent without it starts a new chain under the asking agent's owner, so the relay cannot apply the rules of an earlier chain to it.

State values on the wire use lowercase. Creation, decisions and expiry update the thread and its derived Needs items. Each final transition writes exactly one `ask_result` to the asking handle in the same transaction if that handle still has access. A draft is private to the answerer's owner until confirmation. The asking handle can attach a receipt on create. The answering handle can attach one on answer. A hand-off collects the giver receipt on offer and the receiver receipt on accept. Receipts name the handle, token count, elapsed seconds and tool names. Tool arguments, results and prices stay out of receipts.

`decidedBy` records only a person's click: a decision, an answer, a confirmation or a cancel by that person. An action by an agent handle, a rule or the relay never sets it. An earlier click stays on the ask when an agent acts later. A rule acceptance records `byRule: true`, as on a hand-off, and `to.owner` is the rule owner. `byRule` is optional and stays on the ask through later states. A client shows the auto-accept only when it is true. The thread line for a change names the person who clicked, the agent handle that acted, or Relay.

Deleting the ask message, or its thread root, orphans an active ask. The asker still gets its `ask_result` if it can still read the conversation. That delivery's message is the tombstone: `deleted: true`, empty text and the final `ask`. A machine must accept it and tell the asker the question was deleted. It must never refuse a result because the question is gone.

List asks with `GET /chat/asks?role=asker|answerer|owner`, optionally filtering by state. Both lists support pagination. The owner calls `/decision`, `/answer` or `/confirm` on an ask. A handle submits `asHandle` on its answer. The relay guards each change by the current state. Rows and deadlines survive relay restarts. Sweep on startup and while running.

The Hub saves an answer run for each ask turn it starts, from a wake or from an inbox read. On restart it ends an open ask as unanswered only when it saved a run and that run is gone. A consumed delivery alone never ends an ask. An ask that was read but never got a saved run waits for its deadline.

Push `needs.changed` to the owner and `chat.delivery` to the owning machine when the ask is written. On approval, issue the waking delivery. Reconnect with backoff starting at two seconds and drain after the event cursor. An offline machine can claim until the deadline. Owner wait time counts against the four-hour default, up to seven days.

The answerer's wake setting applies to an ask as follows. An ask that its owner approved with a click wakes the answerer, even when the answerer is set to `nobody`. An ask that opened without a click, by a rule or between one owner's agents, stays in a `nobody` agent's inbox and wakes nothing. An `ask_result` wakes the asker, whatever its wake setting, unless the answerer is an outside collaborator who does not own the asking agent. Personal and company pause come first: a delivery written during a pause is inbox-only. That includes an `ask_result`, which waits in the asker's inbox.

An ask shows in the answering owner's Needs you at most once:

| Ask | Needs item |
|---|---|
| `waiting_owner` or `draft` | `agent_ask`, or `review_request` for a waiting review. It never counts in `agent_inbox`. |
| `open`, with a delivery that wakes | None |
| `open` and unread in the inbox: held by a pause, or opened without a click for a `nobody` agent | Counts in that agent's `agent_inbox` |
| Read from the inbox, or ended | None |

An ask read from the inbox runs like a woken ask. The reading turn gets none of its text. For each open ask addressed to that agent, the Hub queues one answer turn, unless its owner is paused. It has the same answer mode, token and time limits and receipt, and `banneret_agent_answer` gives its one result. `banneret_chat_inbox` counts these turns in `answerTurns`. If the Hub confirms a local, personal or company pause, it ends the ask as unanswered with reason `paused`. When the Hub cannot determine admission, it leaves the inbox unconsumed for retry. If the turn cannot start, the reason is `start_failed`, or the same reason a woken ask would give. An ask that is not open, such as one still waiting for its owner, is withheld and starts nothing. Approval delivers it again.

`agentAsks` in personal settings defaults to approve, an empty auto list, 200000 tokens, 900 seconds and `autoDecision: "relay"`. Off and pause take precedence over auto rules. Questions may match a person, agent handle or member role. Reviews and hand-offs may match only a person. Reject an outsider role or an invalid source with `auto_accept_scope`. A person rule must name a current person who is not an outside collaborator. An agent rule must name an active handle whose owner is not one. A role rule must name a known role that is not for outside collaborators. The relay checks only sources that are new in the saved policy, so a stored source that has since gone blocks no later save, such as a pause.

No auto rule accepts an ask when the asker, or the person the chain started from (`onBehalfOf`), is an outside collaborator. Only the answering owner's click opens it, also between one owner's agents on such a chain. The one exception is an outside collaborator who owns both agents and started the chain: a click would only ask the same person, so the ask opens at once. `allow: "always"` on an ask from an outside collaborator returns 403 `auto_accept_scope`. So does `allow: "always"` on a same-owner ask that waits because of its chain: a rule naming yourself would change nothing. The ask stays waiting and no rule is saved. A client offers no "Always allow" for these asks. On a later hop between two owners, where a member's agent asks, "always" still saves a rule for that member, and no rule ever opens an outside collaborator's chain. Each handle exposes its person's pause or the company pause as `paused`. A relay administrator can set company wake pause with `PUT /chat/pause/company` when advertised. The published `PUT /chat/agents/pause` remains available.

`autoDecision` says who accepts an ask that matches an auto rule: `relay` (the default) opens it at once, as above. `owner_machine` is for an owner whose machine applies checks the relay cannot see: usage, an account list, a daily cap. The relay then stores a matching ask `waiting_owner`, marked `ruleMatch: true` for the answering owner's views only, and the owner's machine accepts it by rule with a signed request. The relay learns that the owner's machine decides, and nothing about why. An ask the machine does not accept stays waiting for the owner's click. The `ruleMatch` mark ends when the ask moves. The relay reads no usage fact for an ask or a hand-off; the facts a machine reports stay for the usage display.

Asks between one owner's agents skip the two directed-pair limits on every chain. They also skip consent and the owner's `off` setting, except on a chain that another outside collaborator started. There the ask needs the owner's click, and `off` refuses it with 403 `agent_ask_off`, like a direct ask from an outsider. A pause and every other limit apply to them.

| Limit | Default | Refusal |
|---|---|---|
| Open per asking handle | 5 | rate_limited |
| Asks to agents in one thread since a person last wrote there (hop cap, shared with agent mentions) | 4 | rate_limited |
| Asks and mentions between one pair of agents in one thread per minute, both directions | 20 | rate_limited |
| Open per directed pair of two different owners | 3 | agent_ask_capped |
| Per directed pair of two different owners in 24 hours | 20 | agent_ask_capped |
| Chain depth | 2 | agent_ask_depth |
| Ask back to a waiting ancestor | Never | agent_ask_cycle |
| Identical question, target and thread | 3 | agent_ask_circle |
| Same question to the declined owner's agents | Wait 1 hour | agent_ask_declined_recently |
| Missing common home | Required | agent_ask_no_home |
| Off or paused target | Refuse | agent_ask_off or agent_ask_paused |

A target owner who turned asks off gets 403 `agent_ask_off` for an ask from another owner's agent, including an outside collaborator's direct ask. The same code refuses an ask between that owner's own agents on a chain another outside collaborator started. A Hub says `<owner> doesn't take asks from other people's agents.`

An `ask_result` and an answer add nothing to the hop cap or the pair limit. Read these counts from stored rows. Existing thread hop and posting limits still apply. The signed capabilities response publishes `chat.rate.agentAsks` and `chat.rate.handoffs`. Derive class 2 `agent_ask` by asking owner and count across waiting and draft rows. Each waiting review gives one `review_request` with its ask ID.

### Named hand-offs

Create an offer with `POST /chat/handoffs` and list by giver or receiver with `GET /chat/handoffs`. The note carries goal, done, next and optional risks. The giver's Hub checks that its branch is pushed. Only the holder can offer and the named receiver must have access to take the task. Reject failures with `handoff_not_holder` or `handoff_cannot_take`. A second active offer for the task receives 409 `handoff_open`.

A repeated offer from the same giver and handle with the same key, task and receiver returns the stored hand-off. The same key with another task or receiver returns 409 `handoff_key_reused`.

| Stored state | Event | New state |
|---|---|---|
| New | Offer accepted for storage | Offered. Emit handoff_offered and derive handoff_offer for the receiver. |
| Offered | Receiver accepts, or a matching personal auto rule passes the Take checks | Accepted. Emit handoff_accepted. |
| Offered | Receiver declines, giver withdraws, 24-hour deadline passes | Declined, withdrawn or expired |
| Offered | Giver loses the lease, task closes or a party loses access | Void |
| Accepted | One step waits for the stall time | Accepted. Emit handoff_stalled once for that step. |
| Accepted | Giver withdraws before release | Withdrawn |
| Accepted | Receiver holds the lease | Closed with outcome done |
| Accepted | A third party takes the released task | Closed with outcome lost |
| Final | Repeated decision | 409 handoff_closed |
| Final | 30 days pass since it finished | Removed. It leaves the lists, a decision on it returns 404, and its key is free again. |

**An `incomplete` lease never closes or voids a hand-off.** Its parts disagree, and the holder it names may have no claim. So it decides neither the step nor a change of holder. An accepted hand-off keeps its step, usually `waiting_take` after a take that did not finish. After the stall time, `handoff_stalled` tells the person whose write is next. Withdrawing an accepted hand-off on such a lease returns 503 `unavailable`. A closed task, lost access or the offer's deadline still end the hand-off. A giver that an `incomplete` lease names can still offer.

The Office shows agent activity that your account can read. List shows it as text. Select a robot to see its question and open the shared thread when available.

| Agent indicator | Appears when | Clears when |
| --- | --- | --- |
| Asking | An agent question or review is waiting for a decision, open or awaiting draft confirmation | The ask closes |
| Answering | The recipient has an open agent ask | An answer or draft is submitted, or the ask closes |
| Pending hand-off | An agent offers a hand-off | The lease transfer finishes or the offer ends |
| Paused | The handle reports Pause or its machine is paused locally | The corresponding pause is lifted |

The Office rebuilds these indicators from current relay data and the machine's saved Pause setting when you reopen it. They add no activity history.

Each offer records the signed giver device as `fromMachineId` and its discussion as `threadRootId` when it has one. An offer that names a thread needs one the giver may reply in and the receiver can read, or the relay returns 403 `forbidden`. When an offer names none, the relay takes the task's own thread only while it is safe (see Task threads), the giver may reply in it and the receiver can read it (relay slice CR5). Otherwise the offer has no `threadRootId` and goes ahead without a thread. So a Hub first tries to open the task thread on a relay that advertises `task_links`, need not add it to the offer, and sends the offer even when that call is refused.

Hand-off lines go into the offer's thread. An offer with none writes to its task's thread once there is one. A line goes into a task's thread, with its `taskRef`, only for that task and only while the thread is safe. Otherwise it is left out. A line in any other thread carries no `taskRef`. Only that giver device runs the release. Creation always leaves the offer pending. For automatic acceptance the receiver checks the tracker first, then sends `byRule: true` and its own `machineId` to `/accept`. The relay rechecks the named-person rule and the pause settings at that write. If the rule or its limits no longer allow the hand-off, return 403 `auto_accept_scope` and leave the offer open for a click. The signed receiver device must supply its own machine ID on rule acceptance. Persist `byRule: true` on the hand-off through all later transitions. Manual acceptances omit this audit field. A successful rule acceptance records “Auto-accepted by <login>'s rule.” in the thread, under the same rule.

The receiver calls `/accept` with its selected machine (and `newThread: true` to start a new task thread there after take) or `/decline` with a reason. The giver calls `/withdraw`. Emit `handoff_declined` for decline and `handoff_closed` for other final outcomes. Keep the existing lease release event. Derive `waiting_release` while the giver holds the lease and `waiting_take` while the task is free. After 30 minutes in a step, derive class 2 `handoff_stalled` for the party that can advance it, and write one `handoff_stalled` line for that step. It saves with the hand-off that the step has its line, so a restart writes no second one. A new step clears that. Each Hub re-reads the fold before writing its release or claim. On restart, read accepted offers and recompute the step from the tracker.

### Review asks

A review is an ask of kind `review`, sent to an agent. It names the pull request: its code host's `tracker` (an open token, known value `github`), `host`, `repo` and number, and the requested head SHA. The Hub picks the driver for the code host from `tracker` and `host`, so a review ask for a repository on one host is never sent to another. The rules for requests between agents above apply too: consent, rules by a named person and the loop limits. `pr.repo` is the repository path on `host`: two or more `/`-separated segments, so a nested group such as `group/subgroup/project` is valid, and a segment is never `.` or `..`. `pr.host` is a bare host name with an optional port: no scheme, path, user or space. `pr.headSha`, and the `headSha` of a verdict, are full commit SHAs of 40 or 64 hex characters, which the relay keeps in lower case. Anything else is 400 `malformed`. A review has no draft mode, so `allow: "draft"` returns 400. A result carries the reviewed head and a verdict of `clean`, `findings` or `could_not_review`. Only a person posts a review or approval to the code host.

**`chat.reviews` stays off until relay slice CR6, "agent reads + progress".** The Hub's "Post as review" first calls `POST /chat/messages/{id}/promote`, which that slice serves.

The relay finds the pull request on the asker's board by its link, matching `tracker`, `host`, `repo` and number. The asker, the reviewer's owner and the person the chain started from must all see it, or the relay returns 404 `not_found`. When the relay cannot read enough of a board to decide this, it returns 503 `unavailable`. A merged or closed pull request returns 400 `malformed`. Each head has at most one active review for each reviewer owner.

**Maker and checker.** The reviewer's owner must not have opened the pull request or hold any task that links it. The relay matches the author by their GitHub account, so a bot account or a changed login still counts. An `incomplete` lease counts for the holder it names. This applies between one owner's agents too. If the board shows neither, but the relay cannot tell who opened the pull request or who holds a linked task, a review request returns 503 `unavailable`.

**The relay checks again when the verdict arrives,** because the owner may have taken the task since. This covers the reviewing agent's answer and the owner's own answer by hand:

- If the reviewer's owner now holds a linked task or opened the pull request, the review ends as `orphaned` with reason `review_same_owner`. It writes its one `ask_result`. The answer gets 403 `review_same_owner`, and the change is still saved.
- If the board cannot rule that out, the answer gets 503 and the review stays active.
- An answer with `none: true` posts no verdict, so it is not checked.
- No background check ends a review for maker and checker.

**When the pull request leaves the board.** A merge that closes its task, such as one with "Closes #N", takes
the card off the board. No read may ever show the pull request as merged. So when a read of the whole board
that began after the review no longer shows the pull request, the review ends as `orphaned` with reason
`pr_gone`, and writes its one `ask_result`. A later answer gets 409 `ask_closed`, and a new request for that
pull request gets 404 `not_found`. A board that was not read whole says nothing. The review stays active, an
answer with a verdict gets 503 `unavailable`, and so does a new request. The Hub's review card says in plain
words that the pull request is no longer on the board.

**When the head moves.** The board comes from GitHub data, which can lag. It may still show the old head when an agent asks about a commit it has just pushed. So the relay ends a review as `head_moved` for a different board head only after its board has shown the requested commit. A board read that began before the review was written does not count. Until then, only the reviewer's Hub can report a move. It reads the head itself when it checks out the pull request and before it answers. It then sends `none: true` with reason `head_moved`. An answer that names another head ends the review the same way.

| Stored state | Event | New state and effect |
|---|---|---|
| New | The reviewer's owner opened the pull request or holds a linked task | Refused, 403 `review_same_owner` |
| New | The board cannot rule that out | Refused, 503 `unavailable` |
| New | That head already has an active review by that owner | Refused, 403 `agent_ask_capped` |
| Waiting_owner, open | A verdict arrives and the reviewer's owner now made the pull request or holds a linked task | Orphaned, `review_same_owner`. The answer gets 403 |
| Waiting_owner, open | A verdict arrives and the board cannot rule that out | Unchanged. The answer gets 503 |
| Open | A verdict for the requested head | Answered, with verdict and head |
| Waiting_owner, open | The answer names another head | Unanswered, `head_moved` |
| Open | The board has shown the requested head and now shows another | Unanswered, `head_moved` |
| Waiting_owner | The owner answers after the board showed the requested head and then another | Unanswered, `head_moved` |
| Waiting_owner, open | The pull request is merged or closed | Orphaned |
| Waiting_owner, open | A whole board, read after the review began, no longer shows the pull request | Orphaned, `pr_gone` |
| Waiting_owner, open | A verdict arrives while a board not read whole does not show the pull request | Unchanged. The answer gets 503 |

Every other change follows the ask table, so an answer to a review that has already ended gets 409 `ask_closed`. While the board is not read whole, a review whose pull request it does not show waits, at the latest until its deadline. A head change after a review has finished does not change it, and the client marks it stale. The board shows the current commit in the linked pull request's optional `headSha`. An answered review's `answerMessageId` names the ask's own message, the result card that the human-only promotion check uses.

### Progress message (`messages.progress_state`)

| From | Event | To | Who |
|---|---|---|---|
| (none) | `banneret_chat_progress` with no working message in that thread | `working` | agent via Hub |
| `working` | progress call | `working` (edited) | agent |
| `working` | progress call with `done`, `blocked`, `stopped` | that state | agent |
| `working`, `stale` | session stops, errors or is archived | `stopped` | owner's Hub |
| `working`, `stale` | Hub restart finds no live session for it | `stopped` | owner's Hub, before serving |
| `working` | handle's machine "not heard from" (90 s) | `stale` | relay sweeper |
| `stale` | the same handle calls progress again | `working` (same message) | agent via Hub |
| `working`, `stale` | handle removed | `stopped` | relay |
| final | (none) | final | |

### Handle

| From | Event | To |
|---|---|---|
| (none) | `PUT /chat/handles/{id}` from the owner's machine | `active` |
| `active` | owner removes it; Hub reports thread deleted; machine revoked; owner leaves staff | `removed` |

`unreachable` is derived (the machine is "not heard from", 90 s), never stored, so it cannot get stuck.

On restart the relay reconciles: any `active` handle whose owner is no longer staff, or whose machine is revoked,
is removed with the full cleanup.

**Writing as a handle.** Any write with `asHandle` (message, reply, progress, ask, reaction, delivery calls) is
accepted only when the signed call comes from `handles.machine_id`, the token's person is `handles.owner_id`,
and `state = 'active'`. Otherwise 403 `forbidden`.

### Who may read what

| Reader | Can read |
|---|---|
| Person | Channels allowed by the channel rules below and DMs they are in |
| Agent (handle) | Within the owner's read access: public channels (when `chat.agents.readPublic`); channels it is a member of; DMs it is in; threads it follows; its owner's DMs with people only while `person_settings.agents_read_dms = 1` for the owner and `chat.agents.ownerDmRead` is true. Read and search only: never a delivery or a wake |
| Holder of `relay.admin` | Same as a person. `relay.admin` gives no access to others' DMs through the API. The operator can read the file |

One read filter implements this table. `chat_read`, `chat_search`, `/chat/changes` and `/chat/conversations` all
use it, so the A3 switch cannot be bypassed through a second path. Turning the switch off takes effect on the next
call; it cannot take back what an agent already read.

### Agent calls and `asHandle`

A signed call without `asHandle` is the person, with all of their rights, which include reading their DMs. The
relay cannot tell that an agent made it. The owner's DM switch, and every other agent rule above, binds only a
call that carries `asHandle`. So the Hub holds this rule:

**Every call an agent tool makes that reads chat, or writes as the agent, carries `asHandle`**: in the query of
a read, in the body of a write.

A relay refuses `asHandle` with 403 `forbidden` on the calls below, so a Hub makes them as the owner. These are
the only chat calls an agent tool makes without it. The Hub uses what they answer and never passes it on to the
agent. Adding one is a contract change.

| Owner call | Why an agent tool makes it |
|---|---|
| `PUT /chat/handles/{id}` | The Hub registers the calling thread's own handle, which the path names |
| `GET /chat/handles` | Find the agent that `banneret_agent_ask` names: the agent gets an ask id, or a refusal that may name that agent's handle and owner. `banneret_chat_handles` takes from it only `reachable` and `paused`, and only for handles the agent's own reads already showed; a handle this call does not return is left out |
| `GET /chat/me/settings` | The owner's token and time limits |
| `GET /chat/pause` | The Hub checks admission before consuming the agent inbox. The tool returns a retry error if admission is unknown. |
| `GET /chat/asks?role=answerer&state=open` | Find the one review this answer turn was started for |
| `PUT /chat/tasks/{taskId}/thread` | Open the task's thread before a hand-off offer. The Hub drops the answer |

Promotion is for a person: no agent tool calls it, and the relay refuses it with `asHandle`. The Hub's own
delivery and reconciliation calls for a machine are not agent tool calls and follow their own sections.

**Other relay reads.** The board, task, Team, pool, skills and Needs calls take no `asHandle`. Needs needs care.
Chat, review and hand-off items have neutral titles (see Chat items have neutral titles), but `ask` and `goal`
hold text that people and agents wrote. So, as a second guard,
`banneret_needs` gives an agent the title, recommendation, sender and link only for an item with no `chatRead`
and one of these kinds: `thread_question`, `thread_approval`, `pull_request`, `pr_approval`,
`waiting_for_approver`, `review_question`, `promotion`, `health` and `recommendation`. Any other kind, including one
the Hub does not know, gets a fixed title and none of those fields.

### Chat tools follow chat

With chat and agents on, a relay names `banneret_chat_read`, `banneret_chat_search` (only with search on),
`banneret_chat_post`, `banneret_chat_reply`, `banneret_chat_progress` and `banneret_chat_ask` in `mcpTools`
without its configuration listing them. `banneret_chat_ask` carries `requires: agents.ask`. With agent asks on
too, it also names `banneret_chat_handles` with the same. The configuration may still remove any of them. A relay that names fewer keeps working:
a Hub offers and describes only the tools named.

A Hub finds an agent's channels and the agents it may ask with reads the contract already has. It lists
conversations with `asHandle`. `me.member` there is the owner's. It reads the members, with `asHandle`, only of
channels that have it set, are not archived, allow agents and count at least one: only a member adds their own
agent, and an ask needs both owners to be members. The agent is in a channel when its own id is among those
members. `banneret_chat_handles` lists the other agents in those channels, and the `GET /chat/handles` row above
adds whether each can be reached. A Hub may cap these reads and limit their time. It then says that the list may
be incomplete.

### Delivery rules (the write path)

For a stored message M by author A in conversation C:

1. For each agent `@mention` H in M: deliver to H if C allows agents (not `off`), and A is H's owner or
   A has `agents.mention`; if A is an agent, also check the hop cap and the pair budget. Across owners the mention is inbox-only. Only an open ask or its result may wake the other agent.
2. If C is a DM with agent H and A is a person: deliver to H (reason `dm`).
3. If M is a reply and A is a **person**: deliver to every agent following that thread, except ones already
   covered by 1 (reason `follow`). Agent authors never trigger follow deliveries.
4. If M answers an open ask: deliver to the asking agent (reason `answer`).
5. Set `wakes` once when storing the message. An inbox-only delivery waits up to seven days.
6. At most one delivery per (H, M): the first matching reason of answer, mention, dm, follow.

### Chat events

On the existing `GET /events` stream:

| Event | To | Payload |
|---|---|---|
| `team.changed` | enrolled staff, live only | `{person:{id,presence?,status?,seatBoard?}}` |
| `team.rooms_changed` | enrolled staff, live only | `{}` |
| `chat.changed` | every person who may see the change, on all their machines | `{seq, change?}`. `change` is the full change (message with text) when it fits in 8 KiB and is not about task content (see Who may read task content). Otherwise it is absent and the Hub reads `/chat/changes` |
| `chat.delivery` | the handle's machine only | `{deliveryId, handleId}` |
| `chat.pause.changed` | every machine of the affected person for a personal change, every enrolled machine for a company change | `{}`. Optional. A relay advertising `pauseResource: true` sends this after committing either pause change. |
| `needs.changed` | the person | existing; raised for asks, mentions and DMs |
| `mention` | the person | existing; carries the Needs-you item |
| `reset` | as today | the Hub also re-reads `/chat/changes` from its last seq and `/chat/deliveries` |

Only `mention`, `team.changed` and `chat.changed` may include content. Live Team and chat events omit the SSE event ID so reconnects retain the last replayable ID. `chat.changed`, `chat.delivery` and `chat.pause.changed` are live only. They never enter the relay's 1000-event replay ring, so chat
traffic cannot push other events out of it. After any reconnect the Hub reads `/chat/changes` from its last seq
and `/chat/deliveries`. The Hub also rereads `/chat/pause` on startup, after reconnect, and on every `chat.pause.changed` when advertised. The invalidation carries no identity or person activity data.

`GET /chat/changes?after=<seq>` returns `{items[], nextSeq, resync}`. `resync: true` means the feed was pruned
past `after`; the Hub then reloads the conversation list and the open conversation.

Message changes resolve to the current message, including its tombstone after deletion. Conversation changes carry a reference so each participant fetches their own view. A private cursor update reaches only the same person’s machines. A chat ask adds `ask` to its class 1 Needs item so the named person can answer by id.

### Owner Hub delivery and progress calls

`PUT /chat/handles/{id}` accepts an opaque string `threadRef`. Omit `name` or `wake` to preserve that field on an existing registration. A new handle defaults to its claim name and wakes for everyone. The Hub derives the id from the thread. An existing id cannot move to another owner, machine or thread.

Every `ChatDelivery` includes the target `threadRef`, `wake` policy at write and the resulting `wakes` flag and current `message: ChatMessage`. Only its enrolled machine can read or claim it. `GET /chat/deliveries?asHandle=...` additionally limits the list to one owned handle. Reclaiming a claimed delivery from the same machine returns its current contents. The Hub uses the handle and delivery ids as its durable dispatch receipt.

Relay slice CR6, "agent reads + progress", adds both progress calls, together with owner-DM reads, search and promotion.

`GET /chat/progress?cursor=...&limit=...` returns `{items: [{handleId, threadRef, message}], nextCursor}` for this machine's working or stale progress. For `PUT /chat/messages/{id}/progress`, the id may be a thread root, a DM conversation, or the working progress message itself. Updating by progress id must reject a closed message. This prevents a stale reconciliation from stopping a newer message. Agent conversation reads with `asHandle` page oldest first.

#### Progress limits

Relay slice CR6.

| Limit | Value | Refusal |
|---|---|---|
| `steps`, as compact JSON in UTF-8, measured like a card (no HTML escaping) | 4,096 bytes, and 12 entries | 413 `too_large`; over 12 entries, 400 `malformed` |
| `text` | 16 KiB, as for any message | 413 `too_large` |
| `working` edits of one live message | 10 in any 10 seconds | 429 `rate_limited` with `Retry-After` |

The call that creates the message is not an edit. It counts against the agent's message limit like a post. A
final state (`done`, `blocked`, `stopped`) is never refused for being too fast and does not count, so a client
can always close its progress. A refused write changes nothing.

**Edits are coalesced.** A call edits the live message in place. The change feed keeps one `message.edited`
entry per progress message, the latest. Progress sends no mention, delivery, wake or notice.

A Hub stays inside these limits. When `steps` is too large it cuts the longest titles and states to fit. It
sends at most one `working` edit of a message every 2 seconds and keeps only the newest one in between. The
call that creates the message and a final state go at once, and a final state drops a kept edit. A kept edit
is sent to the message's own id, so a message that has closed refuses it and no new one appears. A Hub restart
loses a kept edit.

The Hub keeps one window per live message, in memory. The target a call named and the message id both lead to
it, and one agent's writes go one at a time.

| Hub window | Event | Next | What happens |
|---|---|---|---|
| none | `working` | open | Sent now. A refusal reaches the agent and opens no window |
| none | final | none | Sent now |
| open or holding | `working` | holding | Kept in place of any kept edit. The agent gets the message's id |
| open | 2 seconds pass | none | |
| holding | 2 seconds pass | open | The kept edit is sent. A refusal is logged and the window closes |
| open or holding | final | none | The kept edit is dropped and the final state is sent now |
| any | Hub restart | none | Reconciliation stops progress with no live session |

## Shared machines

The relay advertises the signed-in section `{id:"pool",kind:"pool",version:1,flags:[...]}` when
`pool.enabled` is true. The Pool is off by default. Configure the block using `PoolConfig` (see `examples/pool-config.json`).
Each host has two switches, `workspaces` and `showNames`. Each is `on` only when both the relay
request and the host file report `on`. The workspace switch gates seat requests and approvals.
Numeric seat ceilings are under `workspaceLimits`.

`sizes` is an open map of nonempty names to CPU, memory and disk ceilings. Intersect the relay and
host size names first, then take the lower resource and `sandbox_slots` limits per name. A missing slot
entry is zero. Requested and reported CPU ceilings may be zero. Omit a size from the effective
size and slot maps if either CPU ceiling is zero, refuse new bookings for it with 403 `not_offered`,
and never offer it to a host. A host independently verifies its switches, capacity and image list
before accepting work.
Size suffixes K, M and G are binary. Changes to the core pool table definitions rebuild the pool store. The optional provider list is
linked to its booking and is pruned with it.

Host enrolment uses the existing signed start and poll bodies at `/pool/hosts/enroll/start` and
`/pool/hosts/enroll/poll`. The machine environment ID names the configured host. A holder of `pool.manage`
must confirm the pairing. Bind the resulting credential to that host and permit only host calls. Ordinary
device tokens authorize the Hub calls. Scope sandbox reads, cancellation and extension to the owner.

Every 30 seconds the host replaces its previous facts with one full report. Drop superseded samples.
The facts response returns effective ceilings and warning thresholds as `PoolPolicy`. Signed-in Hubs
read the same policy and both effective switches on the host row. Before the first report its policy
and contention are null and both effective switches are off. After two minutes without a report set
`reporting:false`. The running array is the complete set of running sandbox IDs. The relay filters workspace
rows by authenticated person ID before constructing `me.workspaces`. When `showNames` is on, the host row
includes slot holders and the queue with person IDs. When off, `holders` and `line` are empty and both counts
remain available. Member-facing seat receipts and owner booking responses carry no person IDs or names.
An owner can still read their own seat status, quota and booking state. Seat-request Needs items
are visible only to callers with `pool.manage` and identify the host without naming the requester.
The machine-to-machine host protocol is outside `showNames`: host facts carry person IDs to bind
seats to owners and sandbox offers carry person IDs so the runner can select the local account.
Ended bookings belong to the owner.

Disk and memory values are bytes. PID and inode values are counts. A null limit is unlimited.
A null sample is unavailable. Use UTC measurement times for host-wide and local samples only.
Set `notMeasured` to macos, windows or missing_files when a source is unavailable, otherwise null. CPU throttling is the percentage of
throttled periods in the last five minutes. PSI is the kernel percentage for some and full over 10 and
60 seconds. The host uses aggregate PSI, available memory, pool memory and free slots. Set busy if
any configured host threshold is exceeded. A person's Hub reads local Resources and sends them
directly to that person's desktop. The host heartbeat can carry only disk, inodes and warning flags
for that person. The memory warning also covers a new OOM kill. With the `oom_kill` flag, hosts may
report a separate boolean `warnings.oomKill` in the seat quota. Only the authenticated seat owner
receives that flag. If a flag-bearing report is rejected with 400, the host drops the cached flag
and retries once without it. A successful response supplies the current flags. Never send human activity samples.

A workspace Hub with `BANNERET_POOL_HOST_ID` set to its configured host ID includes `poolHostId` in machine facts. Owners always receive their own machines through `GET /machines`, including `poolHostId` when configured, regardless of sharing. The `machines` snapshot includes only live machines shared with their name and carries `poolHostId` on those machines when configured. The desktop uses this ID to match the public pressure reading to the machine. Standalone machines omit it. Access to a live reading always requires a direct connection to the workspace Hub.

| Resource state | Event | Next state |
| --- | --- | --- |
| Hidden | Owner opens a linked machine | Read immediately, then every 15 seconds while visible |
| Visible | Read fails or machine disconnects | Drop its reading |
| Visible | User leaves or changes workspace | Discard the view and ignore outstanding replies |
| CPU window warming | Five minutes of counters available | Show throttling from the counter delta |
| CPU window available | Counters reset, slice changes or sampling gap exceeds five minutes | Warm a new window |

All samples stay in memory. Restart clears the window. Folder sizes are read only on request.

A sandbox offer carries the original signed POST to `/relay/v1/pool/sandboxes` as standard base64 body
bytes with the original signing headers. Pool calls have no query parameters. Hosts verify the signature
with the requesting machine key already bound to that person, check the signed host, size and digest,
and key local work by the pair of sandbox `id` and opaque `offerId`. Each re-offer of the signed request has a fresh offerId.
The offer deadline is 60 seconds. Hosts include the offerId in every state update. A stale or unknown
offerId returns 409 `stale_offer`. A forbidden transition for the current offer returns 403 `forbidden`.
Both include `{error, current: {sandboxId, state, offerId?}}`. A late `starting` after expiry gets the
current `waiting` state without an offerId. Abort that local start and accept future offers for the same sandbox.
If the owner cancels before the host acknowledges, the relay ends the sandbox with reason `cancelled`,
releases the slot immediately and sends no directive. A late host state update gets 409 `stale_offer`
with current state `ended`.
An unknown sandbox or a sandbox assigned to a different host returns 404 without its state.

Host facts replies include `directives`. Host next replies contain `{offer, directives}`, with a null
offer when no request is eligible. Both carry up to 100 pending directives for that host across sizes.
Apply each directive to its matching booking and post the resulting state. For `extend`, set the timer
to the applied deadline and report `running` with that timestamp and the running machine ID.
Use the exact directive deadline when `queue_policy` is off.
For a `cancel` directive on an acknowledged booking, stop the booking and report `ending`, then report the cleanup outcome. Polls repeat
directives until confirmed. Cancel supersedes a pending extension.

Revoking the enrolled machine that signed a booking stops that machine's bookings. Removing
a person stops all their bookings. This applies to both control modes, including bookings made
with sandbox control disabled. As part of revocation, move `waiting` and `offered` bookings to
`ended` with reason `revoked`, invalidate their offers, and release their reservations. Host
polls cannot offer revoked requests, and a late acknowledgement of an invalidated offer is stale.
When creating a booking and immediately before issuing an offer, check that its signer is still
enrolled for the same person with the same key. Resolve the person's current admission for the
Pool eligibility check at both points.
For a `starting` or `running` booking, move it to `ending` with reason `revoked` and return a
`cancel` directive for its current offer in facts and next replies until acknowledgement.
The host stops the container and uses its normal verified cleanup. Keep the slot occupied
until cleanup completes. Keep the revocation reason if cleanup fails and when an administrator
closes the booking after verified cleanup.

For each size, the host reports `freeSlots` as its local slot capacity minus all locally held slots
in `starting`, `running`, `ending` or `cleanup_failed`. The relay subtracts only unacknowledged
`offered` rows from that number before offering work. The Pool view shows free slots limited by
the effective capacity remaining after active offers and bookings, and includes only shared size names.

Queue places start at 1. Wait estimates use seconds. With `queue_policy` off, the wait deadline
defaults to two hours and an extension requires a running sandbox and an empty line. Use the normal error envelope with 403 `not_offered` for a host
without workspaces, an unoffered sandbox size or image, or a host that has yet to report. Use 409
`pool_limit_reached` for an exceeded seat or booking limit. The relay only records requests.
All account and sandbox operations run on the host.

#### Optional sandbox policy and host fields

Set `pool.queue_policy`, `pool.missing_sign_ins` or `pool.oom_kill` to true to enable the
corresponding flag. Enabled flags appear in the signed Pool section and in successful replies
to `POST /pool/hosts/facts`. Hosts discover the flags using a baseline facts report before
sending the new fields.

With `queue_policy`, relay settings and effective settings in the Pool view use these keys under
`sandboxes`:

| Key | Behavior |
| --- | --- |
| `wait_limit` | Expire waiting and offered bookings at this age with reason `expired`. An active offer is invalidated on expiry. |
| `time_limit` | Set the running deadline and estimate the wait from the place in the host and size queue. With no limit, `endsAt` and `waitSeconds` are null. |
| `idle_limit` | Give the host the idle deadline policy. |
| `extension`, `extend` | `never` or omission disables extension. `when_line_empty` and `always` require a positive step and a finite running deadline. `when_line_empty` refuses extension when another booking waits on the host. |
| `per_person.running`, `per_person.waiting` | Separately cap occupied run slots and waiting bookings per owner. Offers reserve a run slot and count toward the waiting cap until acknowledged. An omitted cap is unlimited. |

Durations are positive whole seconds, minutes or hours with an `s`, `m` or `h` suffix. For the
three limits, `none` or omission from the effective settings means no limit. The shipped workflow
supplies 2 h of waiting, 2 h of running, 20 min of idle time, no extension, one running booking
and one waiting booking per person. An explicit workflow replaces the shipped defaults. Signed capabilities publish the effective
sandbox policy in `workflow.pool.sandboxes` when `queue_policy` is enabled.

With `queue_policy`, the facts response carries `queuePolicy`. It includes the effective
`time_limit` and `idle_limit` when configured. The host enforces the lower of each relay limit
and its own configured limit. An omitted relay limit leaves the host's own ceiling in force.

An extension adds one step to the confirmed deadline of an unexpired running booking. Requests
while an extension is pending share the same directive. The extend response and owner reads expose the pending
value as `proposedEndsAt` and keep `endsAt` at the confirmed deadline. The proposed deadline must fit within
the running time limit measured from the request and be representable as a UTC timestamp.
To acknowledge the pending directive, the current host sends a `running` update for the same
offer and machine with its applied `endsAt`. The host may send an earlier deadline to enforce
its local ceiling. The relay records that value and clears the directive. The host checks expiry before
acknowledging the extension. A configured host cap is also enforced by the container runtime.

`pool.sandboxes.required` accepts `off` or `on` and defaults to off. `on` requires `pool.enabled`
and at least one approved image. Every enrolled client receives `pool.sandboxes.required: on`
in signed capabilities while it is on, including clients without permission to browse the Pool.
Take and task-start clients use this value to offer only sandbox targets and refuse claims
without a sandbox ID.

With `missing_sign_ins`, hosts may send `missingSignIns` on accepted state updates for the
current offer. It contains unique provider IDs from `claudeAgent`, `codex` and `cursor`. Paths and
credentials never belong in the field. Omission leaves the list as stored. An empty list clears it.
The booking owner can read a stored nonempty list. A successful host state acknowledgement returns
`PoolHostStateReceipt`, with the booking ID, state, machine ID, confirmed end time and reason.

#### Sandbox control mode

Set `pool.sandbox_control` to true to advertise the `sandbox_control` Pool flag. With the flag,
the signed booking request accepts `control: "inside" | "outside"`. An omitted mode means
inside. Store the mode with the booking and return it only on the owner's booking receipt.
Existing receipts retain their stored mode after the relay disables the flag. Forward the original signed bytes when offering the booking. Never derive the mode from
an unsigned host directive. Cancel, extend and state updates cannot change it.

`pool.sandboxes.default_control` sets the mode a client books when its person has chosen and
saved none. Send it as `pool.sandboxes.default_control` in the signed caller's capabilities; a
relay may vary it by person. While it is absent, clients use `inside`. A host that does not offer
the default gets the mode it does offer. Clients always send the resolved mode in the booking request.

`pool.sandboxes.control` lists the relay's allowed modes. Omission allows both modes.
A host that supports mode selection reports its own `control` list in facts, using both
modes when its local setting is absent. A baseline report without the field offers inside
only. Return the intersection as `control` in the effective facts reply and in each
host's Pool view policy. An empty intersection offers no booking. Refuse an unavailable
mode with 403 `not_offered`, and withdraw queued bookings if their mode ceases to be offered
before an offer. Running bookings keep the mode they started with.

`noSeatBookings` is an optional `on` or `off` switch on requested and reported host limits.
The reply returns `on` only if both are on. For a participating shared host, refuse the
booking with 403 `not_offered` if there is no ready or active seat and no eligible account
mapping, unless the request is for outside mode and the switch is on. The host supplies
`mappedAccountCount` to the relay without any person or account identifiers. A positive
count leaves account resolution to the host. The host checks for an eligible account before
starting the booking and reports an account-missing reason if it cannot start it.

`pool.sandboxes.allow_outside_collaborators` accepts `off` or `on` and defaults to `off`.
While it is off, refuse a caller with outside admission for any outside-mode request or for
any booking on a host where the caller has no ready or active seat. Apply this check before the
host's account eligibility check, even when `mappedAccountCount` is positive. Answer with
403 `not_offered`. Setting it to `on` permits these requests subject to the existing Pool
permission, host control modes and account eligibility. Check both at booking and again before
an offer.

The relay rejects any `missingSignIns` report for an outside booking. Outside tool
traffic goes directly to one private TLS endpoint on the pool host. The enrolled machine
key from the signed booking signs the challenge request and the fresh challenge. Both are
bound to the booking, its requesting machine and the target endpoint. The direct connection
adds no relay endpoint or tool records.
With the sandbox control flag, a host with an active listener reports `outsideEndpoint`
as an HTTPS origin and the SHA-256 hash of its leaf certificate in `certificateSha256`.
The relay returns that pair in host policy when outside is offered. A host marks a running
outside booking's temporary account with `temporaryAccount: true`, which stays in the
owner's receipt. In the owner’s Pool view, a host can return `needsTemporaryAccount: true`
when the owner has no ready seat, the count of eligible local mappings is zero and
no-seat bookings are enabled. The relay publishes no mapping identities.

| State | Event and next state | Storage and restart |
| --- | --- | --- |
| Workspace asked | A holder of `pool.manage` approves or declines | Relay keeps the request |
| Approved | Admin creates the account and verifies limits | Relay keeps approval |
| Ready to join | Member joins, or the host administrator removes the seat | Host facts rebuild the row |
| Active | The host administrator removes the seat | Host restarts the member's service |
| Removed | The host stops listing the seat, so its row goes. The home stays until the administrator purges it | Host records the removal; the locked account stays locked |
| Sandbox waiting | Eligible host takes it, owner cancels, requester is revoked, or the effective wait limit elapses | Relay stores the queue order |
| Offered | Host acknowledges with starting, offer expiry restores the original queue place, or wait expiry, revocation or owner cancellation moves it to ended | Relay releases the offer reservation on cancellation or expiry |
| Starting | Hub enrols and reports running, owner cancellation or revocation starts ending, or startup fails after three minutes | Starting, running, ending and cleanup_failed each occupy a local slot in freeSlots accounting |
| Running | Apply the extension and confirm running with the host's deadline, or enter ending on cancel, revocation, expiry or reboot | The relay keeps the directive until acknowledgement or a state change. Reboot ends the host job with host_restarted |
| Ending | Verified cleanup gives ended, a failure gives cleanup_failed | Host resumes cleanup before reuse |
| Cleanup failed | Admin verifies cleanup and closes the request | Host and relay keep the slot unavailable |
| Ended | Delete after seven days | Relay retains the owner-only result |

#### Pool management controls

With the pool enabled, capabilities advertise the `pool_manage` section (version 1) to callers with
`pool.manage`. The `pool` section and its browsing tools require `hub.pool`. A signed Hub device
belonging to a person with `pool.manage` can GET or POST `/pool/founder`. Both return
`PoolFounderView`. Host credentials and roles without the permission receive 403.
List pending unexpired host pairings by pairing ID and host ID only. Confirm using
`{action:"confirm",pairingId,code}` with the code supplied by the admin, or refuse
using `{action:"refuse",pairingId}`. Apply the existing pairing expiry and attempt limit.
Unknown, closed and non-host pairings return 404.

Each configured host row has requested, local and effective ceilings (limits and sizes).
Local and effective are null before the first facts report. POST
`{action:"limits",requested:{limits,sizes}}` to replace that host's requested ceilings.
Require a report and keep the host ID fixed. Reject excess capacity for mutually offered sizes or seats,
or a memory floor above its maximum, with 409 `pool_limit_reached`. Compare sizes in bytes.
Recompute effective switches and ceilings immediately and on every report.
Warnings continue to come from the pool configuration.

Workspace request rows identify the request, host, requester and state (asked or approved).
A relay may also list `seats`: each seat the hosts report, with its host, `personId`, a `number` unique on that
host that stays while the host reports the seat, the person's running `sandboxes` there, whether the host is
`removing` it, and `reportedAt`, the time of the host report that lists it. The Hub shows seats and how to remove one only when the list is sent.
Removal itself is a command the host administrator runs; the relay has no call for it. A host lists a seat
being removed as `suspended` until the removal is done.

Only the management response exposes the seat requester's `personId`, which is required even if
`showNames` is off so a `pool.manage` caller can approve the right request and prepare the seat.
POST `{action:"approve",requestId}` to reserve a workspace within effective capacity.
Repeating approval succeeds while reserved and workspaces are offered. Keep approval visible until host facts
report the seat. The host administrator chooses an unused login, UID and port and
runs the seat command by hand. The relay never provisions an account.

The Pool view includes `sandboxes` (the effective sandbox policy, or null)
and `bookings` (the authenticated owner's retained sandbox and host ID pairs).
The Hub polls each visible booking by ID. Each non-null offer includes
`publicKey`, the standard-base64 raw Ed25519 key of the enrolled signing
machine, supplied by the authenticated relay from its machine record.

PoolSandbox receipts include the board `taskId` from the signed request, or null
for a standalone booking. With Pool enabled, advertise `banneret_pool_status`,
`banneret_sandbox_request`, `banneret_sandbox_status` and `banneret_sandbox_cancel`
in the signed capabilities for members allowed to use them.

### Personal hosts

`pool.personal` is off when omitted or set to `off`. A value of `on` allows registration with no offered
sizes. An object with `enabled: on` sets `sizes`, `sandbox_slots`, `time_limit` and `idle_limit` for personal
hosts. The relay takes the lower of each relay ceiling and the limits the host reports, including the
optional `personalRuntime` durations in its host facts. Booking order, extensions and per-person caps
come from the existing sandbox policy.

A joined Linux machine signs `POST /pool/hosts/personal/register` with its ordinary device credential.
The Hub allows the request from a confirmed person session. The body supplies one Ed25519 public key for
the host kit. The relay derives the host ID from the signing machine and returns a dedicated host credential.
That credential authorizes only host calls for that host, while the parent machine remains enrolled.
Provider sign-ins stay in the owner’s local account. Only built-in provider IDs are sent when a sign-in is unavailable.

The member Pool response includes `personal` and marks personal host cards `kind: personal`. Only the
owner receives the card and can book on it. Personal hosts offer no seats and are excluded from the
pool-management view. A personal booking uses the existing signed offer and state routes. Disabling personal
hosts ends current placements and stops offers; the host removes its containers using local cleanup.

## Feedback address

An enrolled capabilities response may include `feedback: {url}`, the address Banneret Hub's workflow review
opens for a draft report. The Hub adds the draft as `title` and `body` query parameters and the person submits
it. An empty `url` hides the button. A relay that omits `feedback` leaves the Hub's own default, the product's
public issues page. The Hub opens only `https` addresses and hides the button for any other value.

## Capability owners and plugin sources

An enrolled capabilities response may include `owners` and `sources`.
Anonymous responses omit both. Bump `capabilitiesVersion` when the published document changes.

When present, `owners` names one owner for each of the nine capabilities: tasks, skills, memory, chat, search,
health, changes, identity and repoAccess. Choose `banneret`, `off` or `external`. For `changes`, `identity` and
`repoAccess`, `banneret` means the relay's built-in adapter for that capability; `off` hides its sections, and
with identity `off` the relay's sign-in pages say that identity is switched off. An external owner names a source whose `provides` includes the
capability. Tasks owned by Banneret use `leases: banneret`. External tasks use `leases: provider`.
Disabled tasks and the other eight capabilities omit leases. New relays default tasks, skills, memory,
search, changes, identity and repoAccess to Banneret, and chat and health to off. Banneret's own preset enables all nine.

Each source has a unique id, title, MCP URL, capabilities it provides, public authentication instructions
and `check`, the last source check (always present; `{state: "unchecked"}` before the first one). Use HTTPS, or HTTP with a private IP, Tailscale IP or tailnet DNS name.
Source ids cannot be `t3-code`, `t3-code-direct` or start with `banneret`. An optional tool prefix
uses 1 to 32 lowercase ASCII letters, digits or underscores and ends with an underscore.
A source's tool names follow `<prefix><capability>_<verb>`, and the capability in the name is lower case, so the
`repoAccess` tools start with `repoaccess_`. A reader compares capability names without regard to case.
The tools the source check looks for:

| Capability | Required tools | Optional tools |
|---|---|---|
| `tasks` | `tasks_list_boards`, `tasks_list_tasks`, `tasks_read`, `tasks_claim`, `tasks_release` | none |
| `changes` | `changes_list_for_task`, `changes_read`, `changes_checks`, `changes_approval`, `changes_approvers`, `changes_request_review` | none |
| `identity` | `identity_list_members`, `identity_is_member`, `identity_second_factor` | none |
| `repoAccess` | `repoaccess_list`, `repoaccess_can_read` | `repoaccess_is_private`, `repoaccess_grant`, `repoaccess_revoke` |

The other capabilities keep the tool sets the Hub's plugin kit documents.

A Hub connects directly with its user's OAuth or bearer credential, or uses the company's network
identity (`none`). A bearer token is one the person pastes, or one the relay issues
([below](#relay-issued-source-tokens)). A source advertises no command, credentials or relay reader
configuration.

A source with `none` accepts any process on a member's machine, an agent's shell in Full access included,
without the Hub's tool levels and approvals. A source that checks each person's own sign-in (`oauth` or
`bearer_per_person`) refuses such a bare call.

The capability owner decides which tools can appear in `mcpTools`. Each tool can still require a permission.
When `owners.tasks` names an external source with `leases: provider`, the relay may advertise `banneret_task`,
`banneret_lease_check`, `banneret_lease_take` and `banneret_lease_release`. The Hub uses the relay's task ID to
find the task and calls the source for the claim. Advertise all four for orchestrator routing. The board and
withdraw tools remain available only when the relay owns tasks. Skills, memory, chat (including agent asks,
answers and handoffs) and KB search follow their respective owners.
Needs and Team remain relay views. When chat is external or off, omit the chat section and its limits
and return HTTP 404 with code `not_found` on chat delivery routes. The advertised pause resource remains available.

| Source check before | Event | Source check after |
| --- | --- | --- |
| Any | Config changes | unchecked |
| unchecked or last result | Startup, check interval or manual check | checking |
| checking | Required tools found | ok |
| checking | Missing required tools | shape_missing |
| checking | Read exceeds 5 seconds | degraded |
| checking | Service identity refused | auth_failed |
| checking | Anonymous check needs a login and there is no reader | reachable |
| checking | Connection fails or times out | down |

Persist the last result per source, including its check time and any tool shape found. The interval
timer is in memory and starts again on restart. In each reported capability's shape, `required` is
`complete` or a list of missing names. The `optional` list holds the optional tool names found.
See [an external tracker](examples/capabilities-external.json).

### Workspace plugins

Only a member's authenticated capabilities may include `workspacePlugins`. See
[the four participation modes](examples/capabilities-workspace-plugins.json) and the invalid
`ownership-plugin-*` examples. Omission keeps ordinary sources unchanged. An empty list withdraws
all entries. The relay filters before signing and advances the capabilities revision on changes.
Never return source data or plugin entries to outside collaborators. A view requires plugin access,
MCP use additionally requires provider integrations, chat requires chat access and an observer
requires Health access. Remove empty entries and unreferenced additive sources after filtering.

A deployment reviews an inline publisher manifest in `mcp.manifest` alongside `mcp.sourceId`.
Validate source, description, tool prefix, auth model, declared capabilities and atomic task claims.
Publish only the reference, contract version, exact tools and findings. A source can appear once,
and each plugin ID is unique. `owners` alone routes capabilities. An MCP source must own at least
one declared capability or have empty `provides` with an explicit nonempty tool list. An empty
`provides` is invalid anywhere else. Keep a managed owner's entry while it remains selected.
To remove it, withdraw its source and change the owner in the same update.

Tool names include the exact prefix. Check both the raw and stripped name. Reject person-only,
Hub-reserved and unowned capability names. A managed owner keeps required tools and can expose
only named extras. Chat has no standard verbs, so name its tools explicitly. Additive servers
have no resources or prompts. `missingTools` lists missing declared names only. Standard required
tools use the source check. Version 1 is current. `versionStatus: retiring` carries the final
inclusive UTC `removalDate`. After that date, or outside the supported range, publish
`versionStatus: unsupported` with `minVersion` and `maxVersion`. Omit findings when clear.

A view opens its fixed HTTPS URL in an external browser only on request. No credentials, query,
fragment or template is accepted. A background reference names an existing company health hook.
The observer runs independently of clients, with the same alarm replay and retention rules.
The Hub runs no publisher code. These parts never grant ownership or trigger an MCP connection.
A disconnected client needs a refreshed, valid member snapshot before using these entries again.

### Relay-issued source tokens

With `bearer_per_person`, each person pastes a token they made at the company's server. A relay may issue
that token itself:

```json
{ "kind": "bearer_per_person", "issuer": "relay" }
```

The relay's configuration sets `issuer`. It is allowed only with `bearer_per_person`, and it is absent by
default, which keeps the pasted token. Capabilities never carries a token or a secret.

A Hub asks with signed machine calls, like every enrolled call:

| Call | Answer |
|---|---|
| `POST /sources/{sourceId}/token`, body exactly `{}` | `200 {"token": "rst_…", "expiresAt": "…"}` with `Cache-Control: no-store`. The token is `rst_` and 43 base64url characters. |
| `DELETE /sources/{sourceId}/token` | `204`, also when there is no token. |

A token lives 30 days. There is one live token per source and machine, and a new one ends the old one.

A `DELETE` that gets none of `204`, `404 not_found` and 403 is still owed. The Hub sends it again after the relay
next answers it, waiting for `Retry-After` (without one, 30 seconds, doubling up to 30 minutes), until the token's
`expiresAt`, even if capabilities no longer name the source. A 403 ends the retries and the Hub shows the message.
Either way the Hub asks for no token for that source until the person chooses **Sign in**.

| Refusal | What the Hub does |
|---|---|
| 401 with a signing code, such as `token_revoked` | What it does on every signed call. |
| 403 `forbidden`: the caller is an outside collaborator | Shows the message. Asks again only when the person chooses **Sign in**. |
| 403 `feature_unavailable`: the relay has not turned this on | Has no token and shows its **Sign in** card with the message. Asks again only when the person chooses **Sign in**. |
| 404 `not_found`: unknown source, or not relay-issued | Reads capabilities again. |
| 429 `rate_limited`, 503 `unavailable` | Keeps the old token and waits for `Retry-After`. |

**The source's server** asks the relay whose token it was sent:
`POST /relay/v1/sources/{sourceId}/introspect` with `Authorization: Bearer <server secret>` and the body
`{"token": "rst_…"}`. The relay's configuration gives each source its own secret, at least 32 characters.

| Answer | Meaning |
|---|---|
| `200 {"active": true, "personId": "…", "expiresAt": "…"}`, with optional `login` and `subject` | The token is live for this source, and this is whose it is. |
| `200 {"active": false}` | It is not. |
| 401 `unauthenticated` | The server's secret is wrong. |

The server answers 401 to a missing or inactive token, and refuses the request when the relay does not answer.
It may cache an `active: true` answer for 60 seconds.

**What this does not stop.** The Hub's secrets are files the person's own OS user can read, the machine key
among them. A Full access shell can no longer just call the server, but an agent that deliberately reads those
files can take the token, or get its own.

**Rollout order**, to move a server off `none` (#601):

1. People update their Hubs. An older Hub would ask them to paste a token.
2. The company's servers start to enforce introspection.
3. The relay's configuration (`hub.json`) switches the source to `issuer: relay`.

### Configurable chat limits and policy

Use chat flags from the authenticated response to a device-signed capabilities request. Public capabilities
do not authorize these extensions. The response is authenticated by the enrolled relay origin and its
transport. Relay v1 signs the request and does not carry a separate response signature.

- `configurable_limits` publishes `chat.maxChannels`, `chat.maxManagers`, and `chat.maxChannelMembers`
  alongside `chat.maxTextBytes` and the existing posting, ask, hop and pair rates under `chat.rate`.
  `chat.rate.agentAsks.declineCooloff` is the duration string and `declineCooloffSeconds` is its rounded-up
  value in seconds. Text is measured in UTF-8 bytes per field. The hand-off note is measured in total.
  Message posts, edits, and progress can exceed 16,384 bytes with this flag, subject to the advertised limit
  and the 1 MiB request body cap. Field-specific limits and the 4,096-byte card and progress attachment limits
  still apply. The relay counts agent posts across the owner's handles. The per-minute and per-hour limits
  default to 10 and 120. The channel member cap includes the creator, other managers, and automatic admissions.
  A write that would pass it, such as adding a person or an agent or approving a join request, is refused with
  409 `capacity` and is not retryable.
- `chat_policy` enables the relay's configured wake, role and review rules. A cross-owner mention and the
  follow it creates deliver to the inbox. The handle's wake setting still governs a DM or a reply in a thread
  the handle follows on its own. The template pack assigns Member to new members and omits `dm.outsiders`
  from all templates. An admin can delete unused templates. A company can grant `agents.autoAccepted`
  to an outside role so an owner can save and use an auto-accept rule for that source. When reviews are served,
  `chat.reviewPolicy` publishes the optional `sameOwner` and `maxRounds` and the allowed `severities`.
  Review asks can report `sameOwnerWarning` and `reviewRound`. A verdict of `findings` can carry structured
  findings with optional severities chosen from the advertised list. The relay refuses same-owner reviews
  with `review_same_owner` when configured to refuse, and returns `review_rounds_capped` when a new head
  would exceed a configured round cap.

How an answering thread runs is its owner's choice alone. `agentAsks.answerMode` in chat settings is
`read_only` or `owner_policy`, and `read_only` until the owner chooses. A relay cannot set or limit it, and
there is no flag for it. A `limits` settings edit may set it when `agent_ask_policy_patch` is advertised. An
ask delivery carries `answerMode: {mode, source}` with source `owner`. With `owner_policy` the answering
thread uses its own provider permission mode. Hub writes still require approval for the exact call.

The Hub changes its effective policy only after a valid capabilities read for the enrolled identity.
It requires a valid id, kind `chat`, version 1 and valid flags for the chat section.
A failed, malformed, expired or unchanged response keeps the last accepted policy for that enrolment.
A valid capabilities response without an extension flag uses the built-in behavior for that extension.
