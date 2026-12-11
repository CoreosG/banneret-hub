# The fake relay

`packages/banneret-relay-fake` is a test double for the `/relay/v1` contract in this folder, plus a
conformance suite that runs against any relay. It is never a production relay: by default its state lives in memory,
enrolment has no sign-in page, and a test can approve or refuse any pairing. Release builds do not include it.

## Run it

```sh
node packages/banneret-relay-fake/src/bin.ts --port 0
```

It prints its origin, such as `http://127.0.0.1:41234`. The API is under `/relay/v1`. By default every
pairing is approved as soon as it starts, as the founder `ada-example`. The staff directory starts with `cy-example`, a limited staff member
who has never signed in and has no machines or sessions. Options:

- `--config <path>`: read health sources, dashboard links, critical recipients, board clocks, the stuck cutoff, the optional alarm database path, capability `owners`, plugin `sources` and the `workflow` document from a private JSON file. A source that leaves out `check` is served as `unchecked`; without `workflow` the fake serves the shipped list of release reasons.
- `--manual-approval`: pairings wait until a test confirms them through the control surface below.
- `--network-identity-header <name>`: turns on the optional network identity check, reading the caller's
  identity from that request header.
- `--public-origin <url>`: the origin clients reach the fake at when a proxy sits in front of it. It becomes the
  origin of the `browserUrl` that `POST /enroll/start` returns. Without it the fake uses the request's Host
  header over `http`, which is wrong behind an HTTPS proxy and is refused by the Hub's enrolment client as a
  different origin. The value is a scheme (`http` or `https`), a host and an optional port, with no path; the
  fake exits at start-up on anything else.
- `--host`, `--quiet`.

To demo the fake over Tailscale Serve:

```sh
node packages/banneret-relay-fake/src/bin.ts --port 4100 --public-origin https://<host>.<tailnet>.ts.net:8443
tailscale serve --https=8443 http://127.0.0.1:4100
```

In tests, `startFakeRelay({ port: 0 })` (also `publicOrigin`) from `@t3tools/banneret-relay-fake` returns the same server with
in-process helpers: `approve(confirmCode, person?)`, `refuse(confirmCode, reason)`, `seedNeeds`, `seedRepositories`,
`bumpCapabilities`, `setOwnership`, `publishBundle` and `removeStaff`. `setOwnership({owners, sources})` is a config
change while the fake runs: it validates the new owners and sources as a start would, then changes the capabilities
version and sends `capabilities.changed`. Chat and health keep the owners they started with, because their routes are
fixed at start; a change to either is refused.

The orchestrator designation routes (README, "Orchestrator designations") are always on and keep their records in memory, per person, so two machines of one person see the same records.

Set `"memory": { "relayCopy": true }` in the config to offer private memory copies (memory-copies.md). Each person's
copy holds 5,000 notes and 64 MiB; a PUT past either answers 409 `capacity`. Set `memoryCopyCap`, for example
`{ "notes": 2, "bytes": 4096 }`, to reach a cap in a test.

The snapshot (README, "Snapshot") is built in memory. Files are stored once by the hash of their bytes, and each
person has a list of heads. The fake rebuilds every existing head whenever facts, needs, repositories or machines
change, and on every read of the head, so a head it serves is always current and it never answers 503. A read of
a file checks the caller's own retained heads (their last 16, plus any replaced less than 10 minutes ago), so
shared storage never grants access. `eventClock` replaces the clock that ages
the event log, so a test can prove the 24-hour `Last-Event-ID` bound and its `reset` event without waiting a
day. `handoffClock` replaces the clock that ages finished hand-offs, so a test can show their removal after 30
days.

Set `workflow.featureLocks` when starting the fake to advertise locks to enrolled callers. While it runs,
call `setFeatureLocks(locks)` or send `POST /conformance/v1/capabilities/feature-locks` with
`{ "featureLocks": { "today": { "enabled": false } } }`. Add `toolPolicy` and `memoryPolicy` to the same
body, or to `workflow` at start, to advertise company rules for the Hub's Banneret settings. An empty object clears all locks and keeps the
advertisement. Omitting `featureLocks` removes the advertisement. Bad values are rejected before the version
changes. A valid update changes the capabilities version and ETag, and sends `capabilities.changed`.
The lock conformance cases use their own fake and skip external relays.

The fake names an owner for all nine capabilities, `banneret` unless a test sets `owners`, and serves a `workflow`
document to every enrolled caller. Its board lives on the code host `github.com`, so a review ask must name
`tracker: "github"` and `host: "github.com"` to find a pull request on it.

With chat on, the fake names the chat tools in `mcpTools` by itself (README, "Chat tools follow chat"). It leaves
out `banneret_chat_search` with `search: false`, and every chat tool with chat off.

The fake serves the nine [named role flags](README.md#roles) in its catalog and in capabilities
under `me.namedPermissions`. Pool management and host pairing use `pool.manage`. The lease fold uses
`leases.releaseOthers`, the Checked fixture uses `board.signOff`, and channel moderation uses
`chat.deleteOthers`. In direct messages, authors can delete their own messages. Where Health is
visible, `health.details` shows items marked not measured and `alarms.critical` selects recipients when
no list is configured. The fake accepts the flag for new-member approval, approval requests and shared
usage in roles. Member pairing decisions use the test control surface. General approval requests use the
flag-gated [approval request routes](README.md#approval-requests). Shared-usage reads have no fake endpoints.

With chat on, the fake advertises `agent_ask_policy_patch` and supports scoped settings edits at
`PATCH /relay/v1/chat/me/settings`. Set `chat: { agentAskPolicyPatch: false }` to exercise a relay
without scoped ask edits. The fake accepts preference-only requests with either capability.
The scoped settings conformance cases run only against the fake.

With asks on, the fake advertises `agent_ask_routing` and takes asks that name a person
(`POST /relay/v1/chat/asks/{id}/target` sets the agent). Set `chat: { agentAskRouting: false }` to exercise a relay
without it. The routing conformance cases skip a relay that does not advertise the flag.

Set `chat.configurableLimits` when starting the fake to advertise configurable limits. Invalid values stop
startup and name the offending key. The fake enforces the posting defaults without an override. Set
`chat.reviewPolicy` to advertise `chat_policy` and use its wake rules, role templates and deletion details.
The conformance cases for these extensions use their own fake and skip external relays.

## Run the conformance suite

```sh
cd packages/banneret-relay-fake
vp test run --config ../../vite.config.ts --dir .
```

Without settings it starts its own fake on an ephemeral port. To test another relay, such as the Go relay
in test mode, set its origin:

```sh
BANNERET_RELAY_URL=http://127.0.0.1:8080 vp test run --config ../../vite.config.ts --dir .
```

Use `POST /conformance/v1/pool/offer/expire` with `{sandboxId}` to expire an outstanding offer immediately.

For the shared machine cases, set the config key `pool` to the contents of `examples/pool-config.json`. Set `pool.enabled` to true.
Both `workspaces` and `showNames` require the relay and host to report `on`. The fake refuses
seat requests and approvals with 403 `not_offered` when workspaces are off. It returns counts
without holder or queue identities when showNames is off. Effective sizes are the shared names,
with individually clamped capacities and slot counts. Zero CPU on either side removes the size
from the offer. Seat-request Needs items name only the host. The `pool.manage` response and host protocol
retain the person IDs they need. The shared-machine cases skip external relays.
Host pairings always wait for founder confirmation, including on an auto-approving fake.
Enable `pool.missing_sign_ins` to send provider IDs in sandbox state reports and `pool.oom_kill`
to send the separate seat OOM warning. Facts replies advertise the active Pool flags and runtime policy.
The queue policy cases use the fake's booking clock to exercise deadlines without waiting for wall time.

That relay must run with the network identity check off, and it must expose the control surface below.
Some tests run only against the fake. These need their own store, clock or switches: the empty-store start,
the network identity check, the 24-hour event retention bound, the Team scale fixtures, the 30-day hand-off
removal, an unread task holder, a board that was not read whole, the asks and hand-off switches, and the task thread
config. The tests named "pending relay slice" wait for CR6, "agent reads + progress" (owner-DM reads, progress, search,
promotion).

An ask's pull request is hidden from a limited person unless a board task that person may see lists its number in
`prs`, with `pr.repo` `example-org/example-app`, which is how the fake finds it for a review.

For the task thread cases, the relay under test maps one board to a channel in `chat.boards` and leaves another board
unmapped. The fake maps `platform` to `task-talk`. The suite creates that channel as a private one, so each case controls
who reads it. Because a private channel's name is hidden from non-members, the suite cannot learn it from
capabilities. It expects `task-talk`; set `BANNERET_RELAY_TASK_CHANNEL` for a relay that maps another name. The remap
case renames that channel and makes a new one with the same name, so the mapping points at another channel without a
config change. The channel-name case makes the channel public for a moment and then restores it. Do not map the board to a channel that every member reads, such as `general`. The suite enrols people who
may not see a task, so the relay rightly refuses the thread there and these cases fail. A relay that maps no board has
task threads off: it must not advertise `task_links`, and the cases that need a thread skip.

## Control surface (tests only)

A relay under test replaces the browser sign-in and the founder's decisions with these calls. They are
outside `/relay/v1`, are not part of the contract, and must never be enabled in production. Each takes and
returns JSON.

| Call                                                                                                                                                                                            | Effect                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /conformance/v1/pairings/{pairingId}/confirm` `{code, person: {login, role?, awaitFounder?}}`                                                                                             | The person signs in and types `code`. A wrong code counts toward the 5 that expire the pairing. `awaitFounder` holds a new person in `awaiting_approval`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `POST /conformance/v1/pairings/{pairingId}/approve`                                                                                                                                             | A founder approves an `awaiting_approval` pairing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `POST /conformance/v1/pairings/{pairingId}/refuse` `{reason}`                                                                                                                                   | Refuses with `declined` or `not_staff`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `POST /conformance/v1/pairings/{pairingId}/expire`                                                                                                                                              | Expires the pairing now: `code_expired` while `pending`, `approval_expired` while `awaiting_approval`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `POST /conformance/v1/needs` `{machineId, count, kind?}`                                                                                                                                        | Adds needs-you items for the machine's owner, in this order, and sends one `mention` per item for kind `mention`, then one `needs.changed`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `POST /conformance/v1/repositories` `{count}`                                                                                                                                                   | Adds `count` repositories (`example-org/repo-N`) to the company list, in this order.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `POST /conformance/v1/capabilities/bump`                                                                                                                                                        | Changes the capabilities version and sends `capabilities.changed`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `POST /conformance/v1/bundle` `{bundleSha}`                                                                                                                                                     | Sends `bundle.changed`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `POST /conformance/v1/usage` `{machineId}`                                                                                                                                                      | Returns `{usage}`: the `usage` array of the machine's latest facts (empty when it sent none).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `POST /conformance/v1/snapshot/age` `{login, minutes}`                                                                                                                                          | Moves the replacement time of each of the person's snapshot heads `minutes` into the past, to cross the 10-minute retention floor without waiting. Returns `{heads}`, the number of heads the person holds. Answers 404 when the person has no head. The current head never ages out.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `POST /conformance/v1/snapshot/rebuild` `{login}`                                                                                                                                               | Forces an immediate rebuild of the person's snapshot head, ignoring any rebuild interval. Returns `{changed, etag}`: `changed` is true when the rebuild produced a new head. Heads are immutable, so an unchanged head yields no new head and the current one stays. Answers 404 for an unknown or removed person. Relays with a rebuild interval must honour it in test mode, so suites need not wait out the interval.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `POST /conformance/v1/board/seed` `{boards?: [{id, title?}], tasks: [{id, title, board?, column?, status?, holder?, leaseState?, branch?, projectKey?, restsOn?, prs?, openedAt?, closedAt?}]}` | Replaces the boards and their tasks. `boards` lists 1 to 50 boards in order, each a `dev` board with source `filter`; without it the fake has two, `platform` (Platform) and `ops` (Ops). `board` is the id of the board that shows the task (default: the first board); an unknown id is `malformed`. Task ids and keys stay relay-wide, in seed order, whichever board shows the task. Every card has `kind` `issue`. `column` is a column id (default `free`); `status` defaults to `planned`; `holder` is a login and makes the card a held task whose lease starts now, with that holder as its only assignee; `leaseState` may be `paused` or `conflict` to force those states; `branch` (and optional `projectKey`) let a fact find the task. `prs` is a list of `{number?, state?, checks?, mergedAt?, baseBranch?, approvals?, author?, canApprove?, approvalOnly?}` (`state` defaults to `open`; `number` defaults to 100, 101, ... in seed order; `checks` is a check state; `mergedAt` is a timestamp for a `merged` one, default now). `openedAt` defaults to now and `closedAt` to null. A task may instead carry `comments` (`[{author, body, id?, createdAt?, updatedAt?}]`), `assignees` and `labels` (lists of names): then its lease comes from the lease protocol fold (README, "Lease protocol") and its card's `assignees` are the seeded `assignees`, so `holder` and `leaseState` are refused. Comment ids default to 1000, 1001, ... and `createdAt` to now. `updatedAt` defaults to `createdAt`; a later one marks the comment as edited, and the fold ignores an edited `claim:` or `release:`. Rebuilds every head. |
| `POST /conformance/v1/board/tracker` `{taskId, comments?, assignees?, labels?}`                                                                                                                 | Appends `comments` (same shape as in `board/seed`; ids continue the task's count) to a task seeded with tracker fields, and replaces `assignees` and `labels` when given. Each new counted release adds one `released` feed entry. Answers `{comments}`, the task's comment count; 404 for an unknown task, `malformed` for a task seeded without tracker fields. Rebuilds every head.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `POST /conformance/v1/lease/age` `{taskId, hours}`                                                                                                                                              | Moves the task's lease `lastSignalAt` (and `since`) `hours` into the past, so a test crosses the 6 h stale and 24 h expired lines without waiting. Answers 404 for an unknown or unheld task. Rebuilds every head.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `POST /conformance/v1/machines/age` `{machineId, seconds}`                                                                                                                                      | Moves the machine's last-heard time, and the time each of its sessions entered its state, `seconds` into the past, so a test crosses the 90-second not-heard-from line and the 24-hour line after which the team file drops its sessions, without waiting. Answers 404 for an unknown machine or one never heard from. Rebuilds every head.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `POST /conformance/v1/feed/seed` `{count?, type?, importance?, taskId?, by?}`                                                                                                                   | Replaces the feed with `count` derived entries (default 3), newest first and one minute apart. `type` defaults to `built` and `importance` to `normal`; `taskId` (a seeded board task, else 404) attaches the task, its link and its status; `by` is a login and sets the author. More than 100 entries leave the rest behind `nextCursor`. Rebuilds every head.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `POST /conformance/v1/graveyard/seed` `{cause, count?, taskId?, by?}`                                                                                                                           | Replaces the graveyard with `count` entries (default 1), all with this `cause`, newest first. `taskId` (a seeded board task, else 404) names the task; otherwise each entry gets a made-up task. `by` is a login. Rebuilds every head.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `POST /conformance/v1/checked/seed` `{taskId, by}` (person ids)                                                                                                                                 | Replaces the seeded board task's pull requests with one merged pull request with passing checks, closes the task when it is open and a `checked` label added by person id `by`, and releases any lease. The check is valid when `by` holds `board.signOff`; otherwise `checked.valid` is false with an `ignoredReason` and the card stays `built`. Answers `{valid}`; 404 for an unknown task or an unknown `by` id. Rebuilds every head.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `POST /conformance/v1/map/seed` `{plan, statuses?}` or a stage plan document                                                                                                                    | Sets the stage plan the map is built from; see below. Rebuilds every head.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `POST /conformance/v1/staff/remove` `{login}`                                                                                                                                                   | Removes a person, revokes their machines and sends `staff.removed`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

The fake's `refuse` call also takes the other reasons the contract lists for `refused`.

The Go test relay offers matching operator commands for the seeds (it also needs one for
`board/tracker`): `hub work seed`,
`hub lease age --task --hours`, `hub feed seed`, `hub graveyard seed --cause` and `hub checked seed --task --by
<login>` and `hub map seed --file -` (the plan on stdin). The control calls and the commands do the same thing. `board/seed` also accepts
`preview: {state, url?}` per task, which `GET /tasks/{taskId}` returns. A project board seed supplies
`project`, `viewers`, and `mode` on the board, and `projectItem` on each card. Project issues also supply
`repository`. Both `board/seed` and `checked/seed` reject linked pull requests on project drafts.

Today's Shipped block is `not_measured` (`work_tracker`, `not_configured`) until the first `board/seed`. After that
it lists one item per merged pull request on the board whose `mergedAt` is after the supplied `since` timestamp (all of them without a filter), newest first, at most 20, each with `pr {number, url, repo}`, the task's `ref` and `live`
`no_deploy`. A task with no board card always opened when the fake started and is open, because the fake reads no
issues.

A task seeded with tracker fields folds its comments, assignees and labels on every read with the shared fold
(`packages/contracts/src/leaseProtocol.ts`), using holders of `leases.releaseOthers` as the people who may release someone else's
lease. Its `active` lease ages from the holder's latest comment or heartbeat; `conflict` and `incomplete` never age.
The card carries `lastRelease` from the fold, and `GET /tasks/{taskId}` the same. `feed/seed` with `type` `released`
gives each entry `reason` `done` and `freeToContinue` false.

The fake advertises attested history when a takeover policy is configured or a fixture seeds an attestation.
Task readers can read seeded history even with takeovers disabled.
On a takeover-enabled fixture board, `trackerWriters` on a seeded task lists logins that can
comment, assign and label. With `board.leaseTakeoverAgent` it also accepts takeovers of agent claims, counting
their heartbeats. The fake requires those rights and `leases.takeover` to attest a
notice. The fixture controls can seed a comment with its trusted `takeoverAttestation` record
so readers can replay past acceptances.

The fake computes lease state from age on every read: by default, under 6 h `active`, from 6 h `stale`, from 24 h `expired`. A
held card with a stale or expired lease is in Stuck, never Free. A fact with a matching `taskId`, or a matching
`branch` (and `projectKey`, when the task has one), sets `lastSignalAt` to now and returns the lease to `active`.

For several maps, send `{maps: [{id, title, location, plan, statuses?, partial?}, ...]}` to
`map/seed`. The two entries in [the example index](examples/snapshot-maps.json) use plans
[Accounts](examples/stage-plan.json) and [Reports](examples/stage-plan-reports.json) from two
repositories. Attach their contents as the corresponding `plan` values.

The fake advertises `multi_map` and publishes that ordered index with each plan file. It validates
and resolves blocking across the plans, using the existing seeded board tasks. Use `{unreadable: true}`
as a plan's value to simulate a file read failure, or `partial: true` on an entry to simulate a tracker
read failure while keeping the plan. Use `{maps: []}` to publish an empty index. Multi-map
conformance cases run only against the fake.

`map/seed` takes a stage plan document (README, "Stage plan file") as the whole body, or `{plan, statuses?}` where
`statuses` maps an item id to a status for items with no `task` (the plan itself carries none). Seeding blockers this
way shows propagation: an item seeded `needs_you`, `sent_back` or `ruled_dead` blocks the items that rest on it, and
they block theirs in turn, each listing only its direct blockers in `blockedBy`. A seeded `blocked`, like a card that is
`blocked` on the board, counts as `planned` before the map applies its own `restsOn`, so the map never shows `blocked`
with an empty `blockedBy`. `hub map seed --file -`
reads the document from stdin and sends the same call. The fake accepts any `plan` and judges it the way a relay judges
its configured file, so a test can seed a broken one: a valid plan gives the map section and a `map` head file; an
invalid one (schema, duplicate or unknown ids, a `restsOn` that names nothing, a cycle) leaves the section present with a
`not_measured` map and the reason; `{plan: {"unreadable": true}}` does the same with `unreachable`; `{plan: null}` removes
the plan, so the section and the head key are omitted. The map joins an item's `task` to the seeded board cards by
`tracker`, `host`, `scope` and `key`. The fake's cards use tracker `github`, scope `example-org/example-app` and the key
`1`, `2`, ... in `board/seed` order. An item whose `task` matches no card still carries `task`: id `ref_<hash of the ref>`, the plan item's title (the fake reads no
issues), and the ref with a url; its status is `planned`, because the fake has no issue state. Changing whether the plan exists bumps the capabilities version.

## Lease fold fixtures

`fixtures/lease-fold/*.json` are the shared cases of the lease protocol fold: issue comments, assignees, labels,
founders and `now` in, the lease, `lastRelease` and the counted releases out. The format is in README, "Lease
protocol". `src/leaseFold.test.ts` runs every file through the Hub's fold, in the given order and reversed. The Go
relay runs the same files through its own fold; a new case goes in this folder first, and both must pass it.

```sh
cd packages/banneret-relay-fake
vp test run --config ../../vite.config.ts --dir . src/leaseFold.test.ts
```

## Changing the spec

This folder is the canonical contract. Change `openapi.yaml`, `README.md` and `examples/` here, update the fake
and the conformance suite in the same pull request, and run the suite. Copy the folder
to the relay mirror at `internal/hub/contract/relay-v1/`, where a drift test fails until the copy matches.

For a one-off import, pass the relay checkout's contract folder and its full 40-character commit SHA.

```sh
node scripts/banneret/sync-relay-spec.mjs "$RELAY_CHECKOUT/internal/hub/contract/relay-v1" "$RELAY_COMMIT"
```

Set `RELAY_CHECKOUT` to the local checkout path and `RELAY_COMMIT` to its full commit SHA before running the
command. The import overwrites the canonical `openapi.yaml`, `README.md` and `examples/`. Review the diff
before committing.

Pass `healthSources`, `dashboards`, `criticalRecipients`, `board` and `stuckFoldSeconds` to `startFakeRelay`.
To test the shipped Today cutoff, pass `stuckFoldSeconds` from `docs/banneret/template-pack/relay-defaults.json`
or supply that file to the fake CLI with `--config`. When the setting is absent, the fake omits `foldAfterSeconds`
from Today.
Each test source may supply a `label` (plain words) and a `measurement` with label, state, observedAt and optional summary.
A per-source `secret` enables signed incoming alarms. Sources and dashboards default to empty.
The fake stores alarms and replay receipts in SQLite. Its default `alarmDatabase` is `:memory:`;
supply a disposable database path to exercise restart behavior. Board clocks default to 21600
and 86400 seconds. See the [wire contract](README.md#optional-health-sources-dashboards-and-alarms).

To run both health configurations against another implementation, set `BANNERET_RELAY_URL`
to the manual-approval relay with the directory-only member `cy-example`. Set `BANNERET_RELAY_HEALTH_URL` to a second disposable relay
with auto-approved founder enrolment, webhook sources `alerts` and `cap_0` through `cap_5` using
`BANNERET_RELAY_HOOK_SECRET`,
30/90-second board clocks and a dashboard with id `metrics`, title `Metrics` and URL
`https://metrics.example.org`. Start the second relay with empty alarm state and rate windows.

Board seed PRs accept `baseBranch`, `approvals` (the wire object or null), `author` (login),
`canApprove` (eligible logins) and `approvalOnly` (GitHub's only blocker is review).
Omitting approvals seeds a measured branch with no approval rule. Personal reads resolve
eligible logins against active company people. Reseeding replaces the prior review state.
They also accept `headSha`, the current head commit. A PR seeded without `author` has an unknown opener. The fake
alone accepts `leaseUnknown: true` on a task, for a holder that could not be read. The one case that seeds it
skips other relays. Review asks follow the board as it was last read through a chat or Needs call, so read after
each seed. A seeded board counts as read whole. The fake alone accepts `partial: true` beside `tasks`, for a board
that was not read whole. The one case that seeds it skips other relays.

Select `"officeFixture": "company"` in the JSON config for 500 people, 50 boards and 1,500 working agents. Select `"officeFixture": "community"` for a directory of 2,000 people. Sign in as the default founder to keep the directory count exact.

Set `"teamFeatures"` to a list of `presence`, `status`, `sharing`, `meeting_links`, `wake` and `usage` to advertise only those Team features. The default is the first four, so `wake` and `usage` show only when listed, and `[]` advertises none.
Against `BANNERET_RELAY_URL`, the Team features case expects the list that relay was started with: name it in
`BANNERET_RELAY_TEAM_FEATURES`, comma-separated, in the relay's order. Unset means none.

Pass `--chat` to enable the channel and thread calls. The fake keeps chat in memory. Its JSON config accepts `{"chat":{"enabled":true,"defaultChannels":["general"]}}`. Only org members with channels.seePublic automatically join them. Configure the real conformance target with `chat.enabled: true`.

Task threads are off until `chat.boards`, a list of `{board, channel}`, maps a board to a channel name.
`chat.taskLinks.enabled: false` turns them off again.

In a pairing control request, person.admission may be member or outside. Set role to a template or custom role id and repoKeys to the granted project keys. POST /conformance/v1/outside/check takes {login, reason}. A null reason resumes a paused check. A confirmed revocation requires a new enrolment. Role, chat and request fixtures live in memory for the lifetime of the fake.

### Pause resource

The fake advertises `pauseResource: true` in signed capabilities, including when chat delivery is off.
Set `pauseResource: false` to omit the capability and disable the three pause resource routes.
`GET /relay/v1/chat/pause` reads both switches. The two PUT routes under it change either the caller's
personal pause or the company pause and emit a live `chat.pause.changed` invalidation. The pause
resource conformance cases run only
against the in-process fake. The published ChatSettings GET/PUT cases also run against external relays.

### Chat secret scan and approval requests

Pass `chat.secretScan.patterns` to `startFakeRelay` or in the fake's JSON config. Use
synthetic test data. The fake applies these patterns before chat storage and events, and before approval
request storage even with `chat.enabled: false`. It uses JavaScript regular expressions for fixtures and
rejects invalid expressions with a fixed startup error. With chat enabled and `chat.secretScan.publishPatterns: true`,
signed chat capabilities advertise `secret_scan` and the pattern version. Discovery stays off by default.

Enable the approval request routes with `approvalRequests.enabled` and supply the request types in
`approvalRequests.types`. The types default to empty. Seed a task with its `projectKey` and a linked open change
with `headSha` using `/conformance/v1/board/seed`. A seeded task may supply its tracker `taskUrl` and
`askerUrls` keyed by login. Without an entry for the asker, the response omits `askerUrl`. Evidence can link
to the repository or to the task. Reseed the same task and change with a different head to
simulate a push. The fake keeps approval records in memory for its lifetime and uses the seeded board as its
provider. The first decision and stale timestamp are retained for subsequent calls on that fake.

These conformance cases run against the in-process fake. They skip when `BANNERET_RELAY_URL` is set until the
external relay ships the capabilities and its test target supplies a matching scan and approval fixture.

### Tracker projects

For `POST /conformance/v1/board/seed`, set a board's `mode` to `dev` or `status`, add a
`project` shaped like the [example](examples/snapshot-project-board.json), and list its allowed logins in
`viewers`. Only seeded projects appear. Set `projectItem` on each project task and `repository` on each
issue. Repository grants use the same project keys as the rest of the fake. A draft belongs to its
project, and the conversion repository is visible only to viewers with its repository grant.

Use `chat.configurableLimits` to advertise `configurable_limits` with an effective values fixture. It
appears only in the enrolled capabilities response.

With chat on, the fake advertises `agent_lane` and `recipes` (README, "Agent lane and recipes"). Set
`chat: { agentLane: false }` to exercise a relay without either: no flags, and `lane`, `laneView`, a lane subscription
body and recipe registration are refused with 400 `malformed`. The lane cases in the conformance suite run against any
relay that advertises `agent_lane`.
