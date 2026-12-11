# The relay

**Status:** Approved · 2026-12-01

> Reflects fork `3435387e59` and relay `f88fcedbe`. Map = shipped and approved.

## What it is

A **relay** is a small server one company runs for its own people. Every Banneret Hub machine that joined the
company talks to it through the open `/relay/v1` contract [docs/banneret/enterprise.md:357-360].

- Every call starts from a Banneret Hub or a shared machine's pool service. The relay never dials a machine and
  cannot run anything on one [relay-v1/README.md:14; internal/hub/enrolment/server.go:1-3].
- The contract lives in the fork at `docs/banneret/relay-v1/` and is canonical. Any compatible server is a relay
  [relay-v1/README.md:1-12].
- The reference relay is one Go program, `hub` (`cmd/hub`) [cmd/hub/main.go:1-12].
- The relay holds chat and short-lived team state. The work tracker holds the work record (see
  [tasks-and-leases.md](tasks-and-leases.md)). There is no hosted relay; each company runs its own
  ([RELAY-01](../decisions/RELAY-01-self-hosted-outbound-only-relay.md)).

An enrolled capabilities response can include `featureSwitchLocks` and `workflow.featureLocks`.
These [workspace feature locks](../../banneret/relay-v1/README.md#workspace-feature-locks) come
from relay configuration and follow capabilities invalidation through the ETag, heartbeat version
and `capabilities.changed` event.

## Parts

| Part                             | Where                                                                                                   | Role                                                                                                                                 |
| -------------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Process and commands             | relay `cmd/hub/main.go`, `backup.go`, `internal/hub/staffcmd/*`                                         | `hub serve`, backup, restore, operator commands                                                                                      |
| Sign-in gate                     | relay `internal/hub/auth/*`                                                                             | Unix socket peer check, network identity header, browser sign-in, admission watch                                                    |
| Relay API                        | relay `internal/hub/enrolment/*`                                                                        | `/relay/v1` handlers, signed calls, events, capabilities, snapshots                                                                  |
| Stores                           | relay `internal/hub/store/*`, `internal/hub/store/cache`, `internal/hub/chat`                           | `durable.db`, `cache.db`, `chat.db` ([relay-data-and-config.md](relay-data-and-config.md))                                           |
| Contract mirror                  | relay `internal/hub/contract/relay-v1/`                                                                 | Copy of the fork's contract, Go types, a drift test                                                                                  |
| Status and watchdog              | relay `internal/hub/status`, `internal/hub/watchdog`                                                    | `status.json` for the user id named by `--watchdog-uid` [cmd/hub/main.go:108]; the `watchdog` package is built by no shipped command |
| Relay web pages                  | relay `internal/hub/web`                                                                                | Pages at `/admin/hub`: sign-in, the people page and approvals                                                                        |
| Hub client                       | fork `apps/server/src/banneret/relay/RelayClient.ts`, `RelaySigning.ts`, `Enrolment.ts`, `RelayFeed.ts` | Signs and sends every call; holds the token                                                                                          |
| Contract                         | fork `docs/banneret/relay-v1/README.md`, `openapi.yaml`, `examples/`                                    | The spec                                                                                                                             |
| Fake relay and conformance suite | fork `packages/banneret-relay-fake`                                                                     | Test double and the suite any relay must pass                                                                                        |

## Behaviour

### Process

`hub serve --config <file>` (default `/etc/hub/config.json`; these docs call the file `hub.json`)
[cmd/hub/main.go:105-118]. Start-up, in order:

1. Load the config strictly: unknown keys, missing keys and relative paths are refused [config/config.go:356-376].
2. Listen on the configured Unix socket [cmd/hub/main.go:119].
3. Open `durable.db`. If it cannot be opened, serve only the fail-closed handler: `status.json` says
   `durableStore: broken` to the `--watchdog-uid` user, and everyone else gets 503 "Sign-in is unavailable"
   [cmd/hub/main.go:131-137, 501-515].
4. Check that `roles.default` and `roles.outsideDefault` name stored roles, and that the outside one is for
   outside collaborators [cmd/hub/main.go:139-147].
5. Open `cache.db` (cap 500 MiB) [cmd/hub/main.go:57, 149-153].
6. Load the GitHub App credentials and OAuth client from `appDir` [cmd/hub/main.go:156-173, 483-499].
7. Open `chat.db` only when `chat.enabled` is true [cmd/hub/main.go:287-321].
8. Start the background loops (below) and serve [cmd/hub/main.go:383-390].

Background loops:

| Loop                        | Interval           | What it does                                                                                                                                   | Source                                                          |
| --------------------------- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| Daily sweep                 | 24 h, and at start | Prune audit, sessions, ended pairings, pool expiry; forget the activity facts of revoked machines and of machines silent for more than 30 days | cmd/hub/main.go:228-248; source/workspaces/store.go:22, 263-271 |
| Store health                | 30 s               | Reads the `staff` table; `status.json` shows `broken` on failure                                                                               | cmd/hub/main.go:409-436                                         |
| Admission watch             | 10 min             | Re-reads identity-source membership and two-factor; revokes people who left                                                                    | auth/watch.go:260-306                                           |
| Relay watch                 | 30 s               | Needs-you changes, removed people, snapshot freshness, section changes                                                                         | enrolment/watch.go:25-27                                        |
| Directory and reads refresh | 4 min              | Logins, knowledge, platform reads                                                                                                              | cmd/hub/main.go:268-272                                         |

On SIGTERM the server shuts down within 10 s [cmd/hub/main.go:124-129].

### Commands

| Command                                                                                                          | What it does                                            | Source                  |
| ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- | ----------------------- |
| `hub serve --config <file>`                                                                                      | Runs the relay                                          | cmd/hub/main.go:67-71   |
| `hub backup --out <file>`                                                                                        | Writes an age-encrypted backup to a new file            | cmd/hub/backup.go:53-90 |
| `hub restore --in <file> --identity <file>`                                                                      | Restores into an empty data directory                   | cmd/hub/backup.go:38-52 |
| `hub staff add --github-id --tailscale --role` / `list`                                                          | Adds or lists staff; `add` creates the store if missing | staffcmd/run.go:15-79   |
| `hub pairings list` / `approve <id> --as <id> [--add-staff]` / `refuse <id>`                                     | The operator decides waiting pairings                   | staffcmd/pairings.go:18 |
| `hub facts show --machine <id>`                                                                                  | Prints one machine's stored facts                       | cmd/hub/main.go:8       |
| `hub machines`, `hub lease`, `hub needs seed`, `hub work`, `hub feed`, `hub graveyard`, `hub checked`, `hub map` | Operator and test-relay seeds                           | cmd/hub/main.go:81-98   |

Seed commands work only on a relay with `testInstance: true` [cmd/hub/main.go:6-12; config/config.go:185-187].

### Routes

| Path                                                           | Handler                                    | Source                                            |
| -------------------------------------------------------------- | ------------------------------------------ | ------------------------------------------------- |
| `/relay/v1/…`                                                  | Relay API                                  | cmd/hub/main.go:397                               |
| `/admin/hub/enroll`, `/admin/hub/enroll/…`                     | Confirm and approval pages                 | cmd/hub/main.go:398-399                           |
| `/admin/hub/auth/…`, `POST /admin/hub/staff/add\|edit\|remove` | Sign-in and staff writes                   | cmd/hub/main.go:400-403                           |
| `/admin/hub/status.json`                                       | Status, for the `--watchdog-uid` user only | cmd/hub/main.go:404; auth/service.go:129, 170-178 |
| everything else                                                | Relay web pages                            | cmd/hub/main.go:405                               |

An unknown `/relay/v1` path gets 404 `not_found` [enrolment/server.go:228-230].

### The gate (every request)

The relay listens on a Unix socket behind a TLS proxy (for example Tailscale Serve). The gate runs before
any handler [auth/service.go:154-197]:

1. A request outside `/relay/v1` that carries device or signature headers is refused.
2. Only the user id named by `--watchdog-uid` (default: the relay's own user) may read `status.json`
   [cmd/hub/main.go:108].
3. The peer must be uid 0 (the proxy); anything else is refused.
4. The network login is read from the `Tailscale-User-Login` header. Without one, only `/relay/v1` calls pass,
   and only when `networkIdentity` is `none`, or the call is a join call, a signed alarm hook, or an
   anonymous `GET /capabilities`.

### Signed calls

Every call except the two join calls and an anonymous `GET /capabilities` sends `Authorization: Bearer
<device token>`, `X-Banneret-Device`, `X-Banneret-Counter`, `X-Banneret-Sent-At` and an Ed25519
`X-Banneret-Signature` [relay-v1/README.md:92-100]. The signed bytes, the counter rule and two test vectors are in
[relay-v1/README.md:113-158].

The relay checks in this order; the first failure decides the answer [enrolment/signed.go:96-206]:

| #   | Check                                                             | Failure                                                                                                                                                                                                    |
| --- | ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Signing headers present and well formed                           | 401 `bad_signature`                                                                                                                                                                                        |
| 2   | Token present, at most 256 characters, known by digest            | 401 `unauthenticated`                                                                                                                                                                                      |
| 3   | `X-Banneret-Device` names the token's machine                     | 401 `unauthenticated`                                                                                                                                                                                      |
| 4   | Machine not revoked                                               | 401 `token_revoked` (outside collaborators: the outside reason)                                                                                                                                            |
| 5   | Signature verifies with the machine key                           | 401 `signature_invalid`                                                                                                                                                                                    |
| 6   | Sending time within 2 minutes                                     | 401 `clock_skew`                                                                                                                                                                                           |
| 7   | Credential kind fits the call (shared machine or not)             | 403 `forbidden`                                                                                                                                                                                            |
| 8   | Owner is still admitted; role allowed                             | 401 `token_revoked`, 403 `forbidden`, or 503 `unavailable` with `details.reason: outside_check_pending`                                                                                                    |
| 9   | Network identity equals the machine owner's, when the check is on | 403 `network_identity_mismatch`. For an outside collaborator: after the counter is recorded, the machine is revoked and the answer is 401 `token_revoked` with `details.reason: outside_identity_mismatch` |
| 10  | Counter is new and inside the window                              | 401 `counter_reused`                                                                                                                                                                                       |
| 11  | Per-machine rate                                                  | 429 `rate_limited`                                                                                                                                                                                         |

- **Counter window:** the relay keeps the 256 highest accepted counters per machine, refuses a repeat or one below
  the lowest, and records the counter after the token, signature, clock, credential, admission and network checks
  [relay-v1/README.md:142-148; store/relay.go:32, 668-706]. The per-machine rate check runs after the counter is
  recorded, so a call refused with 429 has used its counter [enrolment/signed.go:178-204].
- The first accepted counter marks the token as used, which stops token re-issue [store/relay.go:462-488].
- The Hub's counter is Unix ms × 1000, or the last counter + 1 when the clock has not moved on. The Hub saves its
  highest counter (`counterMark`) at most every 5 s. On start it waits up to 2 minutes for the clock to pass that
  mark, or reports health `clock_wrong` [RelaySigning.ts:61-100; Enrolment.ts:325, 779, 803-829].

### Errors, limits and sizes

- One error shape: `{error: {code, message, retryable, details}}`. Codes and statuses are fixed in the contract
  [relay-v1/README.md:253-266]. 429 and 503 carry `Retry-After` (relay value 5 s) [enrolment/server.go:344-349].
  Of the retryable codes below, `capacity` is retryable with status 429 only; a 409 `capacity` is not
  [relay-v1/README.md:294].
- Retryable codes: `rate_limited`, `capacity`, `unavailable`, `internal`, `clock_skew` [enrolment/server.go:337].
- The app server follows the answer's `retryable`. An answer without it is retryable on 429 and 5xx
  [apps/server/src/banneret/relay/RelayClient.ts]. A full list of orchestrator records is
  [final either way](orchestrators.md#following-a-move). `clock_skew` is retryable, but it still ends a join with
  the relay's message, so the person can fix the clock.
- Every answer sends `Cache-Control: no-store`, except snapshot files and heads [enrolment/server.go:330-335;
  relay-v1/README.md:363-365].

| Limit                     | Value                                                                    | Kind   | Source                                   |
| ------------------------- | ------------------------------------------------------------------------ | ------ | ---------------------------------------- |
| Request body              | 1 MiB (413 `too_large`)                                                  | safety | enrolment/server.go:30; signed.go:61-73  |
| Signed calls per machine  | 600 a minute                                                             | safety | enrolment/server.go:96                   |
| Join starts per source    | 10 a minute                                                              | safety | enrolment/server.go:96                   |
| Polls per pairing         | 120 a minute                                                             | safety | enrolment/server.go:96                   |
| Pending pairings          | 3 per source, 1000 in all (429 `capacity`)                               | safety | enrolment/server.go:96; enrol.go:141-145 |
| Clock window              | 2 min                                                                    | safety | enrolment/server.go:31                   |
| Open event streams        | 2 per machine (a new one closes the oldest), 256 in all (429 `capacity`) | safety | enrolment/events.go:27-30                |
| Alarm hooks               | 60 a minute per source, 1 MiB, 300 s timestamp window                    | safety | relay-v1/README.md:945-952               |
| Cache file                | 500 MiB                                                                  | safety | cmd/hub/main.go:57                       |
| Hub reply cap and timeout | 1 MiB, 10 s; redirects refused                                           | safety | RelayClient.ts:7-8, 168-170              |

Rate windows are fixed one-minute windows in memory; a restart clears them [enrolment/signed.go:208-247].

### Event stream

`GET /relay/v1/events` is a signed server-sent event stream [enrolment/events.go:218-309].

| Rule                                 | Value                                                     | Source                                      |
| ------------------------------------ | --------------------------------------------------------- | ------------------------------------------- |
| Without `Last-Event-ID`              | live only                                                 | relay-v1/README.md:884                      |
| Replay window                        | the smaller of the last 1000 events and 24 h              | enrolment/events.go:17-20                   |
| Event ids                            | `<boot prefix>-<n>`; a new prefix every start             | enrolment/events.go:61-78, 100              |
| Unknown or too old id                | one `reset` event, then live                              | enrolment/events.go:166-174, 261-266        |
| Keep-alive                           | comment every 25 s; each re-checks the machine and person | enrolment/events.go:21-22, 303-306, 311-334 |
| Slow reader                          | buffer 256; a full buffer closes the stream               | enrolment/events.go:23-25, 122-130          |
| `Last-Event-ID` length               | at most 128                                               | enrolment/events.go:26, 224-231             |
| Third stream from one machine        | the machine's oldest stream is closed                     | enrolment/events.go:135-159                 |
| Over the relay-wide stream cap (256) | 429 `capacity`                                            | enrolment/events.go:156-158, 234-237        |

- The log lives in memory. A restart always ends in `reset` for a resuming client [enrolment/events.go:61-62].
- On `reset` the client refetches `GET /today`, `GET /needs` and `GET /capabilities` [relay-v1/README.md:884-887].
- `chat.changed`, `chat.delivery`, `team.changed` and `team.rooms_changed` carry no id and are not replayed
  [enrolment/events.go:101-104].
- Events this page owns: `capabilities.changed` (per machine, with the new `capabilitiesVersion`),
  `staff.removed` (to everyone, with the person id), `reset` [enrolment/machines.go:290-308;
  events.go:341-347]. `bundle.changed` is in the contract. The reference relay emits it only from the conformance
  control surface [enrolment/events.go:336-339; enrolment/conformance.go:307]. The other events belong to [chat.md](chat.md),
  [today-and-needs-you.md](today-and-needs-you.md) and [team-and-office.md](team-and-office.md).

### Capabilities

`GET /relay/v1/capabilities` is how a relay tells a Hub what it offers [enrolment/machines.go:181-309].

**Agent decision, pending approval.** The Hub pins the relay's Ed25519 public key and the approved
member ID from the enrolment poll. It verifies the complete enrolled response against that key before
using policy. The proof binds the HTTPS origin, device, member, request, status, ETag, revision, expiry,
and exact response bytes. The Hub refuses redirects, rejects older revisions using a persisted mark,
and requires a proof on conditional 304 responses. A verification failure retains accepted policy and
shows “Could not verify the relay’s settings” with Join again for a replacement approval. With no accepted
policy, the Hub withholds relay-provided configuration. A relay that offers no key enrols machines unpinned,
and joins saved before signing stay unpinned: they keep HTTPS-only capabilities until a new approval pins
them. An unsigned `token_revoked` never deletes a pinned machine's credentials or kept policy, nor a
pinned join's replacement in setup; a person confirms by forgetting it or joining again. A refused machine
sends no data, only a body-free capabilities check on a backoff, until that check succeeds. Replacing a
pinned join requires a keyed approval; a keyless one stays in setup with the policy held. Signed capabilities also bind the secret-pattern document by digest.
[Relay contract](../../banneret/relay-v1/README.md#authenticating-the-enrolled-response)
[Enrolment.ts](../../../apps/server/src/banneret/relay/Enrolment.ts)

**Key rotation.** Agent decision, pending review: the relay changes its signing key with a rotation record
in the `X-Banneret-Capabilities-Key-Rotation` header, signed by the pinned key and naming the next one. The
Hub pins the next key once an answer signed with it verifies. A lost key, or a Hub that missed two
rotations, needs Join again. The reference relay does not send the record yet.
[Rotating the key](../../banneret/relay-v1/README.md#rotating-the-key)
[CapabilitiesSignature.ts](../../../apps/server/src/banneret/relay/CapabilitiesSignature.ts)

**Fail closed.** Agent decision, pending review: with `BANNERET_CAPABILITIES_FAIL_CLOSED=1` (off by
default), a pinned join whose answer fails verification turns its company features off until one verifies,
across restarts and through Join again, instead of keeping the last accepted locks. An unreachable relay
does not count. Unpinned joins and the Default and Solo workspaces are unaffected.

- **Anonymous** (no `Authorization`): `displayName`, `iconUrl` (or null), `enrolment {start, browser}`
  [enrolment/machines.go:212-214].
- **Joined:** also `me {id, login, role, admission, permissions, machineId}`, `sections`, `mcpTools`,
  `adapters`, `dashboards`, and when offered `chat` limits, `team` and `snapshot` [enrolment/machines.go:215-250].
  The reference relay also serves `owners`, configured `sources` with their latest checks, and
  `workflow` with the shipped release reasons and pause label [enrolment/machines.go:254-275].
- A request that sends a failing token gets its 401, never the public document [relay-v1/README.md:109-111].
- Sections a person may not use are left out (`team`, `pool`, `health` by permission; `map` for an outside
  collaborator without plan access). `roles` is added for `relay.admin` holders [enrolment/machines.go:231-247].
- `mcpTools` are the tools `hub.json` lists in `mcpTools` plus the tools of switched-on features (chat, agent asks,
  hand-offs, the pool), less the tools of a feature that is off and the chat tools `mcpToolsRemove` names. A role does not
  shorten the list: a tool's `requires` names the permission, and the machine reading the list applies it
  [enrolment/agent_tools.go:37-89; cmd/hub/relay_config_test.go:10-22].
- `capabilitiesVersion` is `c-` + 16 hex of a hash of the caller's document; the `ETag` is the same value in
  quotes. Each facts reply carries it, and `capabilities.changed` announces a new one [enrolment/machines.go:253-273, 286; relay-v1/README.md:905-907].
- The Hub shows only sections it receives and knows; unknown kinds are skipped [enterprise.logic.ts:364-367;
  relay-v1/README.md:899, 909-913].
- Display name defaults to the `org` value; a test relay adds " (test)" [cmd/hub/main.go:560-565].

The relay reads owner and source settings from its config. See
[plugins and capabilities](plugins-and-capabilities.md#the-nine-capabilities-and-their-owners) for
routing and source checks. Banneret Hub ships the neutral [template pack](../../banneret/template-pack/README.md)
as workflow values and a relay configuration fragment. The workflow it receives from the relay is
inline in the capabilities response, so it has the same `capabilitiesVersion`.

### The contract and its versioning rule

- `docs/banneret/relay-v1/` in the fork is canonical: `README.md` (rules), `openapi.yaml` (OpenAPI 3.1 shapes),
  `examples/` (one valid payload per schema) and `examples/invalid/` (payloads a relay must refuse)
  [relay-v1/README.md:3-12].
- The Go relay keeps a byte-for-byte mirror at `internal/hub/contract/relay-v1/`; a drift test fails when the copy
  differs [relay-v1/README.md:8-10; FAKE.md:166-170].
- A change goes in the fork first, with the fake and the suite in the same pull request
  [FAKE.md:175-177]. A one-off import requires the relay checkout's `relay-v1` folder and its full commit SHA
  [scripts/banneret/sync-relay-spec.mjs:10-17].
- The name `/relay/v1` and every `version` field are labels for the current shape. Before launch a contract
  change moves the relay, the Hub, the fake and the spec together, with no compatibility kept
  ([RELAY-02](../decisions/RELAY-02-no-backwards-compatibility-before-launch.md)).
- Capabilities and their feature flags say which features a relay has. They never stand for a contract version
  [relay-v1/README.md, "Capabilities"].
- Clients ignore unknown response fields and enum values; `kind`, section kinds, adapter kinds, role ids and error
  codes are open strings. Request bodies are closed [relay-v1/README.md:909-913].
- Ids are opaque, `^[A-Za-z0-9_-]{1,64}$`; times are RFC 3339 UTC ending in `Z` [relay-v1/README.md:915-920].
- The contract names no organisation; examples use `example-org` [relay-v1/README.md:922-925].

### The fake relay and the conformance suite

- `packages/banneret-relay-fake` is a TypeScript test double for the contract. State is in memory; it has no
  sign-in page; release builds leave it out [FAKE.md:1-5].
- By default it approves every pairing as a fixed example login, a person holding the role template named Founder; `--manual-approval` makes pairings wait for the
  control surface. `--network-identity-header` turns the network check on [FAKE.md:13-24].
- The conformance suite runs against the fake, or against any relay at `BANNERET_RELAY_URL`. The relay under test
  runs with the network identity check off and exposes the control surface [FAKE.md:51-70].
- The control surface `/conformance/v1/…` replaces browser sign-in and approvals in tests. It is not part of the
  contract and is never enabled in production [FAKE.md:89-116; enrolment/server.go:136-137, 237-239]. The Go
  relay's test entry point is `internal/hub/enrolment/cmd/conformance-relay`.
- Shared lease fold cases live in `relay-v1/fixtures/lease-fold/`; both implementations run them
  [FAKE.md:154-164].

## Interactions

1. **Join:** see [workspaces-and-enrolment.md](workspaces-and-enrolment.md).
2. **Heartbeat:** the Hub posts `POST /facts` every 30 s. The reply carries `capabilitiesVersion` and
   `snapshotEtag`; the Hub refetches capabilities or the snapshot head when they change
   [Enrolment.ts:1175-1210; relay-v1/README.md:373-378].
3. **Live updates:** the Hub keeps one `GET /events` stream per relay and resumes with `Last-Event-ID`
   [apps/server/src/banneret/relay/RelayFeed.ts:1035; relay-v1/README.md:884-887].
4. **Reads** go through the same signing ([apps/server/src/banneret/relay/RelayFeed.ts:1035]; snapshot in
   relay-v1/README.md:344-401).
5. **Status:** the relay serves `status.json` over the socket to the `--watchdog-uid` user
   [status/status.go:1-3; cmd/hub/main.go:108]. No shipped command reads it (see Known gaps).

## Mechanism and shipped defaults

| Setting or rule                  | Kind      | Shipped value                                                                                    | Where it is set              | Source                                  |
| -------------------------------- | --------- | ------------------------------------------------------------------------------------------------ | ---------------------------- | --------------------------------------- |
| Relay never dials a machine      | mechanism | always                                                                                           | design                       | relay-v1/README.md:14                   |
| Config file strict               | mechanism | unknown keys refused                                                                             | config                       | config/config.go:356-376                |
| Body, rate, stream, clock limits | safety    | table above                                                                                      | `DefaultLimits`, constants   | enrolment/server.go:96; events.go:17-31 |
| Event replay window              | mechanism | 1000 events / 24 h                                                                               | constant                     | enrolment/events.go:17-20               |
| Network identity source          | mechanism | `tailscale` unless `none`                                                                        | `hub.json` `networkIdentity` | config/config.go:183-184                |
| Test instance                    | mechanism | off                                                                                              | `hub.json` `testInstance`    | config/config.go:185-187                |
| Conformance control surface      | mechanism | off in production                                                                                | code flag                    | enrolment/server.go:134-135             |
| Adapters reported                | mechanism | built-in tracker, membership and knowledge readers when their capabilities have a built-in owner | relay `owners`               | cmd/hub/main.go:634-660                 |

## Known gaps

- The reference relay publishes its shipped release reasons and pause label. Its config has yet to take
  the full workflow template, including configurable review and admission rules.
  [enrolment/machines.go:263-275; internal/hub/config/config.go:113-242]
  [provider seams PRD](../prd/PRD-PLUG-neutral-1-provider-seams.md)
- The contract carries persona and dispatcher items.
  [PRD-RELAY-contract-current-shape](../prd/PRD-RELAY-contract-current-shape.md)
- The network identity check is on unless switched off, and the browser pages need it.
  [PRD-RELAY-admission-settings](../prd/PRD-RELAY-admission-settings.md)
- The `internal/hub/watchdog` package exists, and no shipped command builds or runs it: the relay snapshot has
  only `cmd/hub`. The package would read `status.json` and file tracker issues [watchdog/watchdog.go:206-207].
  → no PRD.
- The public guide says adapters are chosen in config and the relay is "one SQLite file". → no PRD.

## Decisions

- [RELAY-01 Each company runs its own relay; the relay never dials a machine](../decisions/RELAY-01-self-hosted-outbound-only-relay.md)
- [RELAY-02 No backwards compatibility before launch](../decisions/RELAY-02-no-backwards-compatibility-before-launch.md)
- [RELAY-04 What the relay keeps, and backups](../decisions/RELAY-04-relay-data-and-backups.md)
- [RELAY-05 Opt-in features ship off; default templates and safety limits ship on](../decisions/RELAY-05-opt-in-features-safety-on.md)
