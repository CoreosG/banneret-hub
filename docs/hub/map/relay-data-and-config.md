# Relay data and configuration

**Status:** Approved · 2026-12-01

> Reflects fork `3435387e59` and relay `f88fcedbe`. Map = shipped and approved.

## What it is

This page lists what the reference relay stores, how it backs it up, and the keys of its one config file,
`hub.json`. The relay keeps three SQLite files in its data directory (`dataDir`):

| File         | Name in docs               | What it holds                                                                                     | Rebuilt from sources? | Source                                           |
| ------------ | -------------------------- | ------------------------------------------------------------------------------------------------- | --------------------- | ------------------------------------------------ |
| `durable.db` | relay database             | People, sign-in sessions, pairings, machines, roles, audit, Team, alarms, pool, repository access | no                    | cmd/hub/main.go:131; store/durable.go:211-226    |
| `chat.db`    | relay database (chat part) | Channels, messages, DMs, asks, hand-offs; only when `chat.enabled`                                | no                    | cmd/hub/main.go:287-321                          |
| `cache.db`   | relay cache                | Tracker and health facts, activity facts, read caches; one key/value table                        | yes                   | cmd/hub/main.go:149-154; store/cache/cache.go:50 |

The relay can always start from an empty data directory. Work records come back from the work tracker and the
config; chat and alarm history do not [docs/banneret/enterprise.md:373-381]. Keeping the data is
the relay operator's job ([RELAY-04](../decisions/RELAY-04-relay-data-and-backups.md)).

A company can configure `workflow.featureLocks` with a boolean `enabled` value for each switch it
locks. The [relay contract](../../banneret/relay-v1/README.md#workspace-feature-locks) defines how
enrolled machines receive those values. An empty policy leaves all switches to member choices and
defaults.

## Parts

| Part               | Where                                                                                                                                                           |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Relay database     | relay `internal/hub/store/durable.go`, `relay.go`, `relay_roles.go`, `relay_team.go`, `relay_alarms.go`, `relay_repo_access.go`, `relay_operator.go`, `pool.go` |
| Backup and restore | relay `cmd/hub/backup.go`, `internal/hub/store/durable_backup.go`                                                                                               |
| Cache              | relay `internal/hub/store/cache`                                                                                                                                |
| Config             | relay `internal/hub/config/config.go`                                                                                                                           |

## Behaviour

### Schema rule

- `durable.db` carries `PRAGMA user_version`; the current value is 10 [store/durable.go:208-209, 226].
- Opening a store [store/durable.go:66-74, 122-140]:

| File state                              | Result                                                                                         |
| --------------------------------------- | ---------------------------------------------------------------------------------------------- |
| missing, create not asked               | refused (`ErrDurableMissing`)                                                                  |
| missing, create asked (`hub staff add`) | created with the schema and version in one transaction                                         |
| empty, or fails `integrity_check`       | refused as corrupt                                                                             |
| version equals current                  | opened                                                                                         |
| any other version                       | refused, with the steps: stop, delete the file and its `-wal`/`-shm`, add a first admin, start |

- A change to the versioned schema (`durableSchema`) refuses the old store (table above)
  ([RELAY-02](../decisions/RELAY-02-no-backwards-compatibility-before-launch.md)). Some tables are outside the
  versioned schema and are added or dropped on every open (see Known gaps).
- A few tables are added on open with `CREATE TABLE IF NOT EXISTS` (alarms, host links, repository access, Team,
  chat revocations, roles), and the legacy `relay_visits` table is dropped [store/durable.go:141-160;
  store/relay_roles.go:14-21].
- Rebuildable tables (`relay_team` and the test seed tables) are recreated when their definition changes
  [store/durable.go:229-240].
- The journal mode is WAL [store/durable.go:169].

### Tables in `durable.db`

| Table                                                  | Key fields                                                                                                                                                                              | Purpose                                                                                             | Source                                              |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| `staff`                                                | `github_id` (PK), `login`, `tailscale_login` (unique, required), `role` (`founder` or `staff`), `added_at`, `added_by`, `updated_at`                                                    | The people admitted to the relay                                                                    | store/durable.go:212                                |
| `sessions`                                             | `digest` (SHA-256), `csrf_digest`, `github_id`, `created_at`, `expires_at`                                                                                                              | Browser sign-in sessions, 12 h                                                                      | store/durable.go:213; cmd/hub/main.go:202           |
| `visits`                                               | `github_id`, `last_visit_at`                                                                                                                                                            | A person's last relay page visit (see Known gaps)                                                   | store/durable.go:215                                |
| `settings`                                             | `github_id`, `key`, `value`                                                                                                                                                             | Per-person settings; `outside_binding` holds an outside collaborator's bound network login          | store/durable.go:216; auth/watch.go:249-252         |
| `audit`                                                | `at`, `event`, `actor_github_id`, `target_github_id`, `reason`                                                                                                                          | Sign-ins, refusals, staff changes, joins, revocations; kept 365 days                                | store/durable.go:217, 577-578                       |
| `relay_people`                                         | `person_id` (opaque `p_…`), `github_id`                                                                                                                                                 | The opaque person id the contract shows                                                             | store/durable.go:218; relay.go:708-723              |
| `relay_pairings`                                       | `id`, `public_key` (32 bytes), machine facts, `network_identity`, `source`, `code_digest`, `attempts`, `state`, `reason`, `created_at`, `expires_at`, owner fields, `machine_id`        | Join attempts                                                                                       | store/durable.go:219-221                            |
| `relay_machines`                                       | `id` (`m_…`), `environment_id` (unique while live), `owner_id`, `owner_login`, `public_key`, `token_digest` (unique), facts, `enrolled_at`, `last_heard_at`, `revoked_at`, `revoked_by` | Joined machines                                                                                     | store/durable.go:222-224                            |
| `relay_counters`                                       | `machine_id`, `counter`                                                                                                                                                                 | The 256-counter window per machine                                                                  | store/durable.go:225                                |
| `relay_pairing_host_links`, `relay_machine_host_links` | pairing or machine id → host id                                                                                                                                                         | Shared machine links                                                                                | store/relay.go:103-105                              |
| `relay_roles`, `relay_role_assignments`                | role id → definition JSON; person → role                                                                                                                                                | Roles ([roles-and-permissions.md](roles-and-permissions.md))                                        | store/relay_roles.go:17-21                          |
| `relay_chat_revocations`                               | `person`                                                                                                                                                                                | Chat clean-up still owed for a revoked outside collaborator                                         | store/durable.go:160                                |
| `team_people`, `team_rooms`                            | presence, status text, seat board; room meeting URL                                                                                                                                     | Team ([team-and-office.md](team-and-office.md))                                                     | store/relay_team.go:15-16                           |
| `relay_team`                                           | `machine_id`, `sessions`, `share`, `share_usage`                                                                                                                                        | Last heartbeat's reduced Team facts per machine; rebuildable, recreated when its definition changes | store/relay_team.go:13-14; store/durable.go:229-233 |
| `relay_alarms`, `relay_alarm_receipts`                 | (source, id); (source, signature)                                                                                                                                                       | Health alarms and replay receipts                                                                   | store/relay_alarms.go:20-22                         |
| `relay_repo_access`                                    | (`github_id`, `repo`), `permission`                                                                                                                                                     | Last measured repository access                                                                     | store/relay_repo_access.go:7                        |
| `relay_test_*`                                         | seed tables                                                                                                                                                                             | Test relays only; recreated when their definition changes                                           | store/durable.go:233-239                            |

Pool tables live in the same file ([pool-and-shared-machines.md](pool-and-shared-machines.md)).

### Backup and restore

- `hub backup --out <file>` snapshots `durable.db` and, when present, `chat.db` (SQLite `VACUUM INTO` into an
  unlinked temporary file), and writes a tar of `manifest.json`, `durable.db`, `chat.db` encrypted with age to
  every recipient in `backup.recipients` [cmd/hub/backup.go:53-90; store/durable_backup.go:51-200].
- It refuses to run without at least one recipient [store/durable_backup.go:121-124].
- The manifest holds the durable and chat schema versions and the relay revision (`HUB_REVISION`)
  [store/durable_backup.go:137, 149-157].
- `cache.db` is never backed up; it is rebuilt.
- `hub restore --in <file> --identity <age identity>` needs an empty data directory and the same schema versions.
  It stages the files, checks them, and publishes `durable.db` last [store/durable_backup.go:225-310].
- The relay never schedules, requires or checks backups [docs/banneret/enterprise.md:379-381].
- Whoever holds a backup and its age identity can read every DM in it [docs/banneret/enterprise.md:382-384].

### `hub.json`

The file is read strictly: an unknown key, a missing required key or a relative path stops the relay
[config/config.go:356-376]. Changing it needs a restart, except the outside collaborator list, which the
admission watch re-reads [cmd/hub/main.go:371-382].

**Deployment and identity**

| Key                                     | Required | Default            | Rule                                                                      | Source                                             |
| --------------------------------------- | -------- | ------------------ | ------------------------------------------------------------------------- | -------------------------------------------------- |
| `org`                                   | yes      | none               | the identity-source organisation; also the default display name           | config/config.go:170, 421; cmd/hub/main.go:559-561 |
| `repos`                                 | yes      | none               | repositories the relay serves; at least one                               | config/config.go:171, 423-432                      |
| `socket`                                | yes      | none               | absolute path of the Unix socket                                          | config/config.go:173, 436-438                      |
| `appDir`                                | yes      | none               | absolute path holding `app.json`, `client-secret`, the App key            | config/config.go:174; cmd/hub/main.go:483-499      |
| `dataDir`                               | yes      | none               | absolute path of the three database files                                 | config/config.go:175                               |
| `origin`                                | yes      | none               | `https://host[:port]`, no path                                            | config/config.go:176, 439-441                      |
| `displayName`, `iconUrl`                | no       | `org`, none        | at most 80 characters; https icon                                         | config/config.go:180-182, 442-457                  |
| `networkIdentity`                       | no       | `tailscale`        | `tailscale` or `none`                                                     | config/config.go:183-184, 487-489                  |
| `testInstance`                          | no       | false              | allows seed commands; adds " (test)"                                      | config/config.go:185-187                           |
| `roles.default`, `roles.outsideDefault` | no       | `staff`, `outside` | must name stored roles; the outside one must be for outside collaborators | config/config.go:67-83, 360-364                    |
| `access.outsideCollaborators[]`         | no       | empty              | `{githubId, repos}`; needs `networkIdentity` other than `none`            | config/config.go:90-92, 406-420                    |
| `backup.recipients[]`                   | no       | empty              | absolute paths of age recipient files                                     | config/config.go:58-60, 401-405                    |

**Watchdog and host**

| Key                                               | Required | Rule                                                     | Source                                                        |
| ------------------------------------------------- | -------- | -------------------------------------------------------- | ------------------------------------------------------------- |
| `watchdogRepo`                                    | yes      | must be one of `repos`                                   | config/config.go:172, 422, 433-435                            |
| `hostSnapshotFile`                                | yes      | absolute path                                            | config/config.go:177                                          |
| `notMeasuredAlertMinutes`, `answerTimeoutSeconds` | yes      | positive; the `watchdog` package accepts 1–1440 and 1–60 | config/config.go:178-179, 516-518; watchdog/watchdog.go:42-43 |

**Features**

| Key                                                       | Default                                                                                     | Owner page                                                                           | Source                                                                           |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| `chat.*`                                                  | chat off (`chat.enabled` false)                                                             | [chat.md](chat.md)                                                                   | config/config.go:96-163                                                          |
| `mcpTools[]`                                              | empty; at most 256, names `^[a-z][a-z0-9_]{0,63}$`, schema ≤ 16 KiB                         | [plugins-and-capabilities.md](plugins-and-capabilities.md)                           | config/config.go:190-193, 287-321                                                |
| `mcpToolsRemove[]`                                        | empty: no tool is removed; only the seven chat tools, none also in `mcpTools`               | [asks-handoffs-reviews.md](asks-handoffs-reviews.md)                                 | config/config.go:194-196, 327-343                                                |
| `boards[]`, `board` (lease clocks), `stagePlan`           | one `dev` board; clocks 6 h / 24 h; no map                                                  | [tasks-and-leases.md](tasks-and-leases.md), [boards-and-maps.md](boards-and-maps.md) | config/config.go:169, 189, 197-241, 248-289, 485-488, 516-541                    |
| `stuckFoldSeconds`                                        | 604800 (seven days) in the shipped relay configuration fragment; omitted to disable folding | [today-and-needs-you.md](today-and-needs-you.md)                                     | [Relay configuration fragment](../../banneret/template-pack/relay-defaults.json) |
| `healthSources[]`, `dashboards[]`, `criticalRecipients[]` | empty; at most 20 sources, 32 dashboards                                                    | [today-and-needs-you.md](today-and-needs-you.md)                                     | config/config.go:166-168, 490-511                                                |
| `teamFeatures`                                            | empty; presence, status, sharing and meeting links are off                                  | [team-and-office.md](team-and-office.md)                                             | config/config.go:179-181; enrolment/server.go:336                                |
| `team.preset`                                             | `company` when empty                                                                        | [team-and-office.md](team-and-office.md)                                             | config/config.go:93-95, 411-413; enrolment/machines.go:257-260                   |
| `pool`                                                    | off                                                                                         | [pool-and-shared-machines.md](pool-and-shared-machines.md)                           | config/config.go:165                                                             |

Command-line flags, not config: `--config`, `--watchdog-uid`, `--platform-people`, `--domains`
(default `/etc/hub/domains.json`), `--github-api` [cmd/hub/main.go:106-111].

### Workflow document: what the Hub reads

The [default company template pack](../../banneret/template-pack/README.md) provides the workflow
values and the relay configuration fragment for a fresh installation. It contains the default board placement
rules and display order, the Needs-you classes, and the sandbox queue policy. The relay configuration fragment
keeps the pool off. The workflow sets `chat.reviews.sameOwner` to `refuse`,
requires new-person approval by a holder of `enrolment.approve`, and sets the approval wait to `7d`.
It leaves `chat.agents.wakeDefault` absent. The reference relay still implements review refusal and
the seven-day wait directly.
[relay internal/hub/chat/reviews.go:178; relay internal/hub/store/relay.go:30,360]

The relay serves the company's workflow document inline in the joined capabilities response
([plugins-and-capabilities.md](plugins-and-capabilities.md)). The Hub keeps the last one read per relay, in memory
only, and replaces it on every capabilities read; leaving the relay clears it. Take, Release, the agent tools and
the join page read that copy [apps/server/src/banneret/relay/WorkflowDocument.ts:55-95],
[apps/server/src/banneret/relay/RelayFeed.ts:899]. A key that is absent or malformed has no rule.

`workflow.safeguards`, the caller's role's [safeguards](safety.md#safeguards), is the exception: the Hub saves the
last valid value with the join, so it still applies after a restart or while the relay cannot be reached.

| Key                    | Shape                                  | Limits the Hub applies                                                                                                                                                                                                                             | When absent                                      |
| ---------------------- | -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| `release.reasons`      | `[{id, label, freeToContinueDefault}]` | at most 32; `id` an open token, never `other`, `lost_claim` or `take_failed`; first of a repeated id wins; label 1–80 Unicode code points, non-blank after trimming, with no line breaks, shown exactly as given; a broken entry alone is left out | the Hub's shipped list (7 reasons)               |
| `leases.labels.paused` | string                                 | 1–50 Unicode code points, non-blank after trimming, with no line breaks. The Hub trims it and rejects `.`, `..` and labels containing `/`                                                                                                          | no pause label: a release labels no pull request |

| State          | Event                             | Next                        | Persists |
| -------------- | --------------------------------- | --------------------------- | -------- |
| unread         | capabilities read                 | read                        | no       |
| read           | capabilities read again           | read (new copy)             | no       |
| read or unread | relay left, or another machine id | unread                      | no       |
| read           | Hub restart                       | unread until the first read | no       |

While unread, the Hub offers the shipped reasons and adds no pause label.

## Interactions

- `hub staff add` creates the store and its first person [staffcmd/run.go:55-67].
- The daily sweep prunes `audit` (365 days), expired `sessions` and ended pairings (8 days). It forgets the activity
  facts of revoked machines and of machines silent for more than 30 days; a machine's branch history keeps only the
  last 30 days [cmd/hub/main.go:228-248; source/workspaces/store.go:22, 178-179, 263-271].
- Removing a person deletes their `staff` row; a trigger removes their role assignment
  [store/relay_roles.go:18-20; store/durable.go:385-400].

## Mechanism and shipped defaults

| Setting or rule       | Kind      | Shipped value                                           | Where it is set     | Source                                     |
| --------------------- | --------- | ------------------------------------------------------- | ------------------- | ------------------------------------------ |
| Store schema mismatch | mechanism | refuse to start; operator starts fresh                  | code                | store/durable.go:138-140                   |
| Damaged store         | safety    | every sign-in refused; status `broken`                  | code                | cmd/hub/main.go:131-137                    |
| Session life          | safety    | 12 h                                                    | constant            | cmd/hub/main.go:202; auth/service.go:70-75 |
| Audit kept            | mechanism | 365 days                                                | constant            | store/durable.go:577-578                   |
| Activity facts kept   | mechanism | 30 days after a machine was last heard (see Known gaps) | constant            | source/workspaces/store.go:22, 263-271     |
| Cache size            | safety    | 500 MiB                                                 | constant            | cmd/hub/main.go:57                         |
| Backup                | mechanism | optional; age-encrypted; at least one recipient         | `backup.recipients` | store/durable_backup.go:121-124            |
| Backup contents       | mechanism | `durable.db`, `chat.db`                                 | code                | store/durable_backup.go:137-185            |

## Known gaps

- `visits` stores each person's last page visit; storing a person's activity is not wanted.
  [PRD-RELAY-no-visit-records](../prd/PRD-RELAY-no-visit-records.md)
- `staff` is keyed by GitHub id and requires a Tailscale login; `role` allows only `founder` or `staff`.
  [provider seams PRD](../prd/PRD-PLUG-neutral-1-provider-seams.md); [PRD-RELAY-admission-settings](../prd/PRD-RELAY-admission-settings.md)
- The relay serves older review asks as stored. Review asks missing `tracker` or `host` are omitted from the page.
  A map item is also omitted when its stage-plan task leaves `host` off its ref.
  [provider seams PRD](../prd/PRD-PLUG-neutral-1-provider-seams.md)
- The reference relay serves shipped release reasons and the pause label. Its config has yet to
  load workflow and admission settings from the template.
  [provider seams PRD](../prd/PRD-PLUG-neutral-1-provider-seams.md);
  [PRD-RELAY-admission-settings](../prd/PRD-RELAY-admission-settings.md)
- `watchdogRepo` is required and must be one of `repos`, although no shipped command runs the `watchdog` package
  ([relay.md](relay.md) Known gaps). → no PRD.
- Within chat, agents, DMs, search, private channels and task links are on unless set to false once `chat.enabled`
  is true [config/config.go:97-98; cmd/hub/main.go:304-313]. → no PRD.
- Tables outside `user_version` and the open-time drop of `relay_visits` are compatibility steps that
  [RELAY-02](../decisions/RELAY-02-no-backwards-compatibility-before-launch.md) rules out
  [store/durable.go:141; store/relay_repo_access.go:5-6; store/relay_roles.go:14-15]. → no PRD.
- Activity-fact retention is a fixed 30 days in code, not a company setting.
  [PRD-RELAY-no-visit-records](../prd/PRD-RELAY-no-visit-records.md)
- The public guide describes shared threads (encrypted read-only copies with copy limits) that the relay does not
  implement [docs/banneret/enterprise.md:386-392].
  [PRD-RELAY-shared-thread-copy-limits](../prd/PRD-RELAY-shared-thread-copy-limits.md)
- The public guide's backup list ("channels, direct messages, staff and settings") does not match the files
  backed up (all of `durable.db` and `chat.db`). → no PRD.

## Decisions

- [RELAY-02 No backwards compatibility before launch](../decisions/RELAY-02-no-backwards-compatibility-before-launch.md)
- [RELAY-04 What the relay keeps, and backups](../decisions/RELAY-04-relay-data-and-backups.md)
- [RELAY-05 Opt-in features ship off; default templates and safety limits ship on](../decisions/RELAY-05-opt-in-features-safety-on.md)
