# PRD-PLUG: Provider seams, company workflow document and named permissions

The Hub and relay must work for a company that does not use GitHub, and must hold no value that is only true for
one company. GitHub stays the adapter the fork ships and enables. This PRD is the umbrella for that work.
Other areas list their own instances; this PRD states the rule and lists the plugins and
providers instances.

## Status

Approved PRD · 2026-12-01. Partly built. R5 and criterion 7 are built and folded into
[map/providers.md](../map/providers.md), [map/tasks-and-leases.md](../map/tasks-and-leases.md) and
[map/asks-handoffs-reviews.md](../map/asks-handoffs-reviews.md).
The Hub also reads `release.reasons` and `leases.labels.paused` for R6 and R7.
The plugin kit carries the release reason as an open token. The reference relay serves the shipped
reasons and pause label.

The relay contract and fake relay define the nine R8 flags in the [roles map](../map/roles-and-permissions.md#named-permissions).
The reference relay uses named permissions internally. Its public role contract has yet to expose the flags.

Banneret Hub ships the neutral [R9 template pack](../../banneret/template-pack/README.md). Loading and applying
the complete workflow template in the reference relay remains open. R9 also requires the relay to accept
built-in chat ownership with `chat.enabled: false` and built-in health ownership with `healthSources: []`.
The configuration fragment leaves the two owner keys absent and keeps both features disabled.
R10 is folded into the [enterprise guide](../../banneret/enterprise.md#adapters), [plugin guide](../../banneret/plugins.md)
and map pages below.
The Hub reads the workflow document inline from the capabilities response, and the plugin checker takes it with
`--workflow` (open points 3 and 13).
R11 is built, with **Release for** the holder in the card menu and on the Task tab, and folded into
[map/tasks-and-leases.md](../map/tasks-and-leases.md).
The plugin checker has behaviour cases for R2's three capabilities, and the join page names their owners
([map/plugins-and-capabilities.md](../map/plugins-and-capabilities.md)).
The contract's `Login` takes dots and underscores, so R3's plain logins are no longer limited to GitHub's shape
(open point 23); the reference relay still has to match.

- Agent decision, pending review: the delegated release action reuses the Release button and dialog, naming the
  holder, with no mockup of its own.

## Current behaviour

The [providers map](../map/providers.md#the-work-record-on-the-relay) and
[capability owners map](../map/plugins-and-capabilities.md#the-nine-capabilities-and-their-owners)
describe the built-in adapters and the external owners the reference relay accepts.
The [roles map](../map/roles-and-permissions.md#named-permissions) describes the named permissions.
The reference relay keeps the same-owner review check and the seven-day approval wait in code
[relay internal/hub/chat/reviews.go:178; relay internal/hub/store/relay.go:30,360].

## Requirements

### Seams

**R1. Capability owners on the relay.** The relay config takes `owners` (one per capability) and `sources`
(id, title, url, prefix, provides, auth). The relay publishes both in the joined machine's capabilities response, bumps
`capabilitiesVersion` on change, filters `mcpTools` by owner, and runs the source check with the states in the
contract (`unchecked`, `checking`, `ok`, `shape_missing`, `degraded` after 5 s, `auth_failed`, `reachable`,
`down`). The last check result per source is persistent; the interval timer is in memory.

**R2. Extended capability list.** The capability list gains three capabilities beside the six:

| Capability                             | Operations the product needs                                                                                                                                                                                                                                                                  |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `changes` (change requests and checks) | list a task's linked change requests; read one (base, head, state, draft, author, mergeability); check state of the head; approval state (`required`, `have`, `stale`, code-owner and last-push conditions as neutral facts, or null when unmeasurable); eligible approvers; request a review |
| `identity` (identity and directory)    | sign a person in; stable opaque subject id; display login; "is a member"; "second factor on"; list members                                                                                                                                                                                    |
| `repoAccess` (repository access)       | the company's repository list (`owner/name`, url); may person X read repository Y; grant and revoke outside access where the provider supports it                                                                                                                                             |

`tasks` keeps its operations: list boards, list tasks, read task, claim, release, current holder.

**R3. One interface per capability on the relay.** Each capability is an interface that takes and returns plain
data and opaque ids. No GitHub type or numeric GitHub id crosses it. GitHub is one adapter per interface.
Adapters read the organisation, host, repository scope and usage allowances from configuration. The relay uses
the configured repository scope for work collection, repository access and knowledge reads.

**R4. Driver selection on the relay.** Config names the adapter per capability: `banneret` (the built-in
adapter, GitHub for `tasks`, `changes`, `identity` and `repoAccess`), `external:<source>` (a plugin, through the
source's MCP tools with a read-only service identity for relay reads), or `off`. Every capability, identity
included, takes `banneret`, `external:<source>` or `off`. A missing adapter hides its sections. With identity
`off`, the relay signs no one in by itself, and its sign-in pages say that identity is switched off.

**R5. Driver selection in the Hub.** Built; folded into [map/providers.md](../map/providers.md) ("Selection in the
Hub's Banneret code").

**R6. Release reasons as configuration.** The plugin contract carries the release reason as an open token. The
relay serves the company's list of `{id, label, freeToContinueDefault}` in the workflow document (R7). The Hub
and plugins accept any token on that list plus `other` with free text.

### Company workflow document

**R7. One workflow document, served by the relay.** The relay serves one document, read with the capabilities,
holding every company policy value the product needs. Keys (each area's PRD gives the content):

| Key                                                                  | Content                                                                                                                                               | Owning area |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| `board.columns`                                                      | ordered rows of conditions over tracker facts, each naming a column and status                                                                        | TASK        |
| `board.stuck`                                                        | stuck rules: condition type, threshold, severity, order                                                                                               | TASK        |
| `leases`                                                             | clocks, settle window, label names, whether an assignee counts as a hold                                                                              | TASK        |
| `release.reasons`                                                    | R6 list                                                                                                                                               | TASK, PLUG  |
| `needs.classes`                                                      | which item kind lands in which Needs-you class                                                                                                        | UI          |
| `chat.reviews`, `chat.asks`, `chat.handoffs`                         | review and ask rules, limits, same-owner rule, hand-off note fields                                                                                   | CHAT        |
| `chat.agents.wakeDefault`                                            | whether colleagues may wake a new agent                                                                                                               | CHAT        |
| `admission.approval`, `admission.approver`, `admission.approvalWait` | `required` or `none`; the permission an approver must hold (default `enrolment.approve`, which the shipped Founder role template holds); waiting time | RELAY       |
| `branches`                                                           | per repository: integration branch, release branches                                                                                                  | TASK        |

The code keeps only condition types, counters, permission checks and the safety limits listed in each area's
map. Policy keys absent from the document mean "no rule" in the product mechanism.

**R8. Named permissions replace role-name checks.** Every check of a role id becomes a named
permission that any role can hold. At least: `enrolment.approve`, `leases.releaseOthers`, `board.signOff`,
`pool.manage`, `alarms.critical`, `requests.approve` (CHAT owns the final list). The
staff table stores an opaque subject and a role id, with no fixed role values. The unserved relay `/mcp`
gateway and its `policy.WorkRepo` wiring are removed (no backwards compatibility before public launch).

### Defaults and literals

**R9. The shipped default template pack.** The mechanism holds no value: an R7 key absent from the workflow
document means "no rule". The fork ships one default template pack: role templates, default skills and
agent-facing texts (join rules, review and ask prompts, skill and memory rules), board and stuck rules, release
reasons, Needs-you classes, review and ask rules, lease clocks and pool queue rules. It is enabled out of the box.
A company may replace it or switch any part off. It sets today's values for the R7 keys, including the same-owner
reviewer refusal and the 7-day approval wait, with two exceptions it never switches on:

- `chat.agents.wakeDefault` is absent: the pack never sets it, so a new agent wakes only for its owner until its
  owner turns waking on.
- Opt-in features stay off on a new relay, including one started from the configuration the fork ships: chat,
  the four office features (presence, status, sharing, meeting links), health, the usage display, outside
  access and the pool. A company turns each on in its relay configuration. Memory copies and Banneret-only
  memory mode are a person's own opt-in: never switched on by the template pack; a company may forbid a memory
  copy in its relay configuration.

It holds no organisation, repository, host, person, board, domain, label, link keyword or branch name that one
company created for its own use. A company's own values live only in that company's own configuration. In the
pack, the six original capabilities are owned by the built-in provider and the three new ones by the GitHub
adapter; owning a capability does not turn an opt-in feature on. The
contract's "new relay" defaults (chat and health off) stay.

**R10. Documentation matches the seam.** `enterprise.md` "Adapters" and `plugins.md` "This slice specifies…"
describe what exists: built-in adapters per capability, external sources per capability, and which capabilities
an external source can own today.

### Delegated release

**R11. A task plugin may let one person release another's claim.** It is an optional operation of the plugin
contract, `tasks_release_delegated`. The call names the claim and its holder, so a delayed release cannot end a
newer claim. The plugin authorizes the acting person from their own sign-in. The Hub offers the action only when
the plugin lists the tool, says this person may release this claim, and the relay grants them
`leases.releaseOthers`. The conformance checker covers refusal, reassignment and repeats.

## Acceptance criteria

1. A relay configured with `owners.tasks = external:acme` and a source `acme` publishes both in
   `GET /relay/v1/capabilities`, omits the tasks tools from `mcpTools`, and reports a source check state.
2. Changing `owners` in config changes `capabilitiesVersion`; a Hub heartbeat then shows the new owners within one
   heartbeat.
3. **A second adapter passes the same conformance cases.** For each of `tasks`, `changes`, `identity` and
   `repoAccess`, one Go case set runs against the GitHub adapter (with the recorded GitHub fakes) and against a
   file-backed test adapter; both pass every case. For `tasks` through a plugin, the released
   `banneret-plugin-check.mjs` passes against the template's `examples/linear-tasks`.
4. Product code and documentation use no company-specific names.
5. Providers, hosts, repository scope and usage allowances come from configuration. Changing repository scope
   changes which repositories the adapter serves. Changing a usage allowance changes the allowance the adapter uses.
6. With the Founder role template renamed and given the same permissions, every power it held still
   works. A role without `enrolment.approve` cannot approve a new person.
7. Built: Take, Release and Post review through the GitLab driver with the person's own `glab` login
   [apps/server/src/banneret/lease/LeaseService.gitlab.test.ts].
8. A relay whose workflow document has no `board.stuck` key shows no stuck items; with the default
   configuration it shows today's stuck items.
9. The plugin checker accepts a release reason `waiting_on_vendor` when the workflow document lists it.
10. With a plugin that offers delegated release, a person with the grant releases the claim they saw; after the
    task is claimed again, the same release changes nothing. Without the tool, the plugin's yes or the relay's
    grant, the Hub offers and sends nothing.

## Mechanism vs default

- Mechanism: capability interfaces, owner selection, source check, workflow document keys, named permissions.
- The mechanism holds no value. The shipped default template pack sets built-in owners, GitHub adapters,
  today's workflow values and the four role templates; it is enabled out of the box and a company may replace
  it or switch any part off.
- Off (never switched on by the template pack): waking another person's agent, and the opt-in features listed in
  R9. A person or a company turns each on.
- Fixed rule (no setting changes it): sign-ins never pass through the relay.
- Safety (ships on with working values; a company may loosen it): rate and size limits that protect the relay;
  new-person approval required unless a company sets `none`.

## Out of scope

- A runtime loader for adapter code in the relay or app (no Go plugins, no WASM).
- Own SSO, SCIM or identity provider; a hosted multi-tenant relay; a task database in core. A third party may
  ship a task database as a plugin.
- Chat as an external capability beyond what the contract already allows.

## Settled points

1. A relay-side external adapter reads through the source's MCP tools with a service identity, as the contract
   already allows [docs/banneret/relay-v1/README.md:1949-1950].

## Open points

2. The exact named permission list belongs to CHAT's roles PRD.
3. Agent decision (pending approval): the workflow document is one inline `workflow` section of the joined
   capabilities response, so it always has the version `capabilitiesVersion` names. Basis: R7 says the document is
   read with the capabilities; one response has one version and no second call that can drift. Rejected: a separate
   endpoint with its own version tag. Only `release.reasons` has a specified shape (`{id, label,
   freeToContinueDefault}`; `other` is always accepted and never listed); every other key is an object whose content
   its area's PRD owns.
4. Agent decision (pending approval): a task ref always carries its `host`, and a review ask names `tracker`, `host`
   and a repository path that allows nested groups, so no Hub path defaults to `github.com` or reads `owner/name`.
   These are replacements, not additions. Basis: R5 and the rule of no backwards compatibility before launch.
   Rejected: keeping `host` optional with a GitHub default, which picks the wrong host for a non-GitHub ref.
5. Agent decision (pending approval): a release reason is an open token (a lower-case letter, then up to 31 of
   `a-z 0-9 _`) read as written from line 1 of the release comment; line 1 text that is not a token reads as
   `other`. Basis: R6. The fold does not check a token against the company's list, so an old release stays readable
   when the list changes.
6. Agent decision (pending approval): the tools of the three new capabilities are named with the lower-case
   capability, so `repoAccess` tools are `repoaccess_*`, and readers compare capability names without regard to
   case. The source check requires `changes_list_for_task`, `changes_read`, `changes_checks`, `changes_approval`,
   `changes_approvers`, `changes_request_review`; `identity_list_members`, `identity_is_member`,
   `identity_second_factor`; `repoaccess_list`, `repoaccess_can_read`, and treats `repoaccess_grant` and
   `repoaccess_revoke` as optional. Basis: R2 and the existing `<prefix><capability>_<verb>` rule; tool names are
   lower case.
7. Agent decision (pending approval): the input and output shapes of the thirteen tools of open point 6 are the
   plugin kit's [packages/banneret-plugin-kit/src/company.ts; docs/banneret/plugins.md]. A change request is read
   by an opaque `changeId`; a person by an opaque `personId`, shown with a display login of up to 100 characters
   without spaces; a repository by its path, which allows nested groups; `changes_approval` returns the contract's
   `PrApprovals` or null when the provider cannot measure it; `identity_second_factor` returns true, false or null;
   long lists page with an optional `cursor`; writes take the optional `idempotencyKey` the task tools use. Basis:
   R2's operation list, R3's plain data and opaque ids, and open point 4's nested paths. Rejected: reusing the
   contract's `Login` pattern for display logins, which has GitHub's shape.
8. Agent decision (pending approval): a source's `search_query` takes `{query}` of at most 256 characters and
   returns `{data}`, the shape of the Hub's own knowledge search it replaces; the plugin kit publishes it as the one
   required search tool. Basis: the existing required-tools rule and the built-in search tool's shape.
9. Agent decision (pending approval): a source that lacks a required tool of a capability it owns loses only that
   capability's tools in a thread; the rest of the source stays usable, and Take and Release stop only when tasks
   is incomplete. The capability part of a tool name is read without regard to case, and `tasks_claim`,
   `tasks_release`, `changes_request_review`, `repoaccess_grant` and `repoaccess_revoke` are always writes that
   need approval. Basis: the relay contract's case rule and the per-capability source check. Rejected: failing the
   whole source, which let one missing change-request tool stop Take and Release.
10. Agent decision (pending approval): the pause label is `leases.labels.paused` in the workflow document, a label
    name of 1 to 50 characters. Without it, a release labels no pull request and a take removes none. The claim
    label stays `claimed`, because the relay's fold reads the same constant. Basis: R7 (`leases` holds label names),
    PRD-TASK-configurable-board-and-lease-rules R7, and the rule that an absent key has no rule. Rejected: a
    configurable claim label in the Hub alone, which would make the Hub's fold and the relay's disagree.
11. Agent decision (pending approval): the Hub offers and writes only a reason on the company's list or `other`, and
    its server refuses any other token with the list in the message. Without `release.reasons`, and before a
    relay's capabilities are read, it uses the shipped list; an empty list leaves only `other`. A hand-off release
    uses `handing_over` when the list has it and otherwise `other` with the words "Handing over to @<login>". A
    sandbox release still needs a note and free to continue, but any listed reason. Basis: R6 and the contract's
    "Until a relay serves a key, the Hub uses the defaults it ships". Rejected: always accepting `handing_over`,
    which would write a token the company does not offer.
12. Agent decision (pending approval): a chat line for a release reads "<who> released the task: <label>." with
    the configured label for a listed id or the shipped label for a known id. Other reason text shows as written.
    This replaces the Hub's own sentence per shipped reason. Basis: R6 and AC9 (labels as given).
13. Agent decision (pending approval): the plugin kit accepts any token as a release reason except `lost_claim` and
    `take_failed`, and does not check it against a list, which a plugin does not have. The checker takes the
    relay's workflow document with `--workflow FILE` and releases with its first listed reason, `handing_over`
    when the list is absent, or `other` with a note when the list is empty. Basis: R6 and AC9.

14. Agent decision (pending approval): where the driver can pin a verified credential, use it for the write.
    GitLab has no such hook. For **Post as review**, the account can change after the viewer lookup, during the
    merge request head read or relay promotion, until the note write. For **Promote**, it can change after the
    viewer lookup until the issue comment write. Relay promotion precedes that lookup. For a pause label, it can change after
    the viewer lookup, across the merge request and label reads, until the label write. Any of those writes may
    use the replacement account. The change would be on the person's machine. The review note includes its
    reviewed SHA so the reader can identify which commit the findings cover.
15. Agent decision (pending approval): every tracker whose driver has no `banneretCommentEdits` hook fails a lease
    read, so only GitHub and GitLab carry leases. GitLab's hook reads GraphQL `lastEditedAt`, and any value reads as
    an edit. Basis: an edited `claim:` or `release:` counts for nothing; reading a comment without an edit time as
    unedited would let an edited claim count. Rejected: REST `updated_at`, which also moves for changes that are not
    edits; a second, fork-owned `glab api` reader.
16. Agent decision (pending approval): before automatic review checkout, read the driver's local CLI configuration
    and require the exact tracker, host and port to have a recorded token or user. If the login record is missing
    or the host is disabled in Hub settings, show the host and leave the ask open for an explicit click. The
    viewer lookup and Git fetch both wait. Task leases and reviews refuse IP literals, single-label hosts,
    `localhost` names and ports outside 1–65535. Basis: another agent can nominate a host, while the person
    controls which host their machine contacts.

17. Agent decision, pending review: `--workflow` also takes a saved capabilities response and reads its inline
    `workflow`, so an author can pass what the relay served without cutting it apart.
18. Agent decision, pending review: delegated release is the tool `tasks_release_delegated` with `claim` and
    `holderId`, plus the per-caller `lease.releaseAllowed` on `tasks_read`, and answers `released`,
    `claim_changed` or `refused`. Rejected: a field on `tasks_release`, which a plugin that ignores unknown fields
    would read as a plain release.
19. Agent decision, pending review: delegated release is a person's action only; agents get neither the Hub's
    offer nor the plugin's tool.
20. Agent decision, pending review: the checker requires its first actor to be allowed to release the second's
    claim whenever a plugin lists the tool, and tests refusal only if the second actor lacks that right.
21. Agent decision, pending review: the checker takes what it cannot discover as flags: `--task-id` names a task
    with an open change request, and `--person-id` a person who cannot read the first listed repository.
22. Agent decision, pending review: beyond the shapes of open point 7, the checker requires a tool error for an
    unknown `changeId`, `not_eligible` or a tool error for a reviewer who may not approve, and `member: false` for
    an unknown person.
23. Agent decision, pending review: a contract `Login` is 1 to 100 ASCII letters, digits, `.`, `_` and `-`,
    starting with a letter or digit, the shape the claim line parser already reads. Rejected: any text without
    spaces, as open point 7 allows for a display login, which would let `/` or `@` into claim lines and mentions.

## Folds into

`map/providers.md` (work record table), `map/plugins-and-capabilities.md` (owners), `map/relay.md` (config),
`map/roles-and-permissions.md` (permissions), and `map/relay-data-and-config.md` (template defaults).

## Sources

Code and contract citations above; [map/providers.md](../map/providers.md); [map/plugins-and-capabilities.md](../map/plugins-and-capabilities.md).
