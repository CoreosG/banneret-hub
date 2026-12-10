# Banneret Hub: system map, decisions and requirements

**Status:** Approved · 2026-12-01

Each map page names, at its head, the fork and relay revisions it describes: fork `3435387e59` and relay
`10097e3ab`, or fork `dc78f29f` (0.1.1307) and relay `1b83753c`.

This folder describes Banneret Hub well enough to rebuild its code from scratch, and the running system from a
relay database backup. It describes what exists and what is approved. It holds no tasks, plans, backlog, stage
plans, phases, budgets, schedules, next steps or status; those live in issues, boards and operations documents,
which may link to these pages and to the PRDs.

## How this folder is organised

| Part                       | What it holds                                                                                                                                                                                                                  | When to read it              |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------- |
| [map/](map/)               | The current approved state: what each part is, how it behaves (states, rules, invariants, errors, limits) and how it interacts (contracts, events, data model, flows, dependencies). Every statement cites code or a document. | First. It stands on its own. |
| [decisions/](decisions/)   | Why a thing is the way it is: the context, the boundaries and the rejected options. The map links to them but is understandable without them.                                                                                  | When a map rule looks odd.   |
| [prd/](prd/)               | Requirements and acceptance criteria for approved changes that are not built yet. Each carries its approval line.                                                                                                              | Before building a change.    |
| [glossary.md](glossary.md) | One glossary from shipped definitions: one word per concept.                                                                                                                                                                   | Whenever a word is unclear.  |

Rules for keeping it true:

- **The map describes only what ships and is still approved.** Where the code differs from the approved
  design, the map lists a known gap and links to the PRD that holds the approved behaviour.
- **New behaviour starts from an approved PRD.** A change of mind becomes a PRD, or an edit to an existing
  PRD, before code moves.
- **The map moves with the code.** A pull request that changes behaviour updates the map in the same pull
  request; any other pull request states that behaviour did not change.
- **A PRD is temporary.** A shipped PRD is folded into the map and archived. An archived PRD moves to
  `prd/archive/` with a `Folded into:` line. It is history, so no entry point links to it.
- **Approval works through pull requests.** A change to this folder lands as a pull request. While the company
  has a single approver, merging after CI passes is the approval. Review-based approval applies once there are
  other contributors. Each decision and PRD carries one status line: `Approved decision · <date>` for a
  decision, or `Approved PRD · <date>` for a PRD, followed by its build state (for example
  `Approved PRD · <date>. Not built.`). A PRD's line stands under its `## Status` heading. A decision's line
  may instead start with `**Status:**`. Map pages, this page and the glossary carry
  `**Status:** Approved · <date>`.
- **Decision records are few.** A separate decision record is written only for an approved decision or a
  hard-to-reverse one. Any smaller choice is a one-line row with its reason in the PRD's settled points; a
  question with no answer stays in its open points. A choice that began as the writer's own proposal is named in
  the pull request description, so the approver sees it. It is approved with the rest.
- **Audits test rebuildability.** Audits include a rebuildability test: an agent reconstructs a module's
  behaviour and contracts from these docs alone and diffs that against the code; anything missing is a docs
  gap.

## What Banneret Hub is

Banneret Hub is T3 Code with a team layer on top. One person can use it alone. A company adds a relay, a
small server it runs for its own people. The parts:

| Part            | What it does                                                                                                                                                           | Map page                                                                                           |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| The app         | The desktop app, or a background service with a browser. It runs agent threads on the person's own machine, with the person's own provider sign-ins.                   | [desktop-service-cli.md](map/desktop-service-cli.md)                                               |
| Workspace       | The scope a person works in: Personal, or a company the machine has joined.                                                                                            | [workspaces-and-enrolment.md](map/workspaces-and-enrolment.md)                                     |
| Relay           | One company's server. It admits people and machines, holds chat, and serves read views of the company's work. It never runs agents.                                    | [relay.md](map/relay.md)                                                                           |
| Work tracker    | Where tasks, claims and decisions are recorded. GitHub is the shipped adapter. Writes use the person's own sign-in.                                                    | [tasks-and-leases.md](map/tasks-and-leases.md), [providers.md](map/providers.md)                   |
| Agents          | AI agents in threads. A person's main orchestrator coordinates that person's work. Agents of different owners work together through chat, asks, hand-offs and reviews. | [orchestrators.md](map/orchestrators.md), [asks-handoffs-reviews.md](map/asks-handoffs-reviews.md) |
| Plugins         | A company's own servers that take over a capability (tasks, skills, memory, search, chat, health).                                                                     | [plugins-and-capabilities.md](map/plugins-and-capabilities.md)                                     |
| Shared machines | Machines a company offers for seats and sandboxes.                                                                                                                     | [pool-and-shared-machines.md](map/pool-and-shared-machines.md)                                     |

## Kinds of rule

Every map page separates these, in its "Mechanism and shipped defaults" table.

| Kind            | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Mechanism       | What the product can do: its settings, states and limits. Product code holds no policy value. A policy key that is absent from configuration means "no rule".                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Shipped default | The fork ships one default template pack: role templates, default skills and agent-facing texts (join rules, review and ask prompts, skill and memory rules), board and stuck rules, release reasons, Needs-you classes, review and ask rules, lease clocks, pool queue rules. It is enabled out of the box. A company may replace it or switch any part off. It holds no company-specific literal: no organisation, repository, host, person, board, domain, label, link keyword or branch name that one company created for its own use.                                                                                                                                                                                            |
| Opt-in          | Never switched on by the template pack; a person or a company turns each on. Waking another person's agent is off: a new agent wakes only for its owner until its owner turns waking on. Opt-in features are off on a new relay, including one started from the configuration the fork ships: chat, the four office features (presence, status, sharing, meeting links), health, the usage display, outside access, the pool. A company turns each on in its relay configuration. Memory copies and Banneret-only memory mode are a person's own opt-in: never switched on by the template pack; a company may forbid a memory copy in its relay configuration. Waking and sharing their machines also stay each person's own choice. |
| Safety limit    | A limit that protects machines, secrets or privacy. It ships on with working values. A company may loosen it. New-person approval is safety (a company may set no approval). The shared-thread copy limits (30 days, 25 MiB per thread, 2 GiB per relay) are safety: on by default with these values, and a company may change them.                                                                                                                                                                                                                                                                                                                                                                                                  |
| Fixed rule      | A rule no setting changes, for everyone. It is not a safety limit: a company may loosen a safety limit, but no setting changes a fixed rule.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Company value   | True only for one company: its organisation, repositories, hosts, people and rules. It lives only in that company's own configuration record, never in the product or its default templates.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

The public Hub and Banneret deployments use T3 Code authorization when no workspace policy is set.
Hub exact approvals, device confirmation, person-authority checks and cross-workspace grants are
policy mechanisms that ship dormant. See [the security model](map/safety.md).

A policy value such as the same-owner reviewer refusal, the 7-day approval wait, or the pool's 2-hour limit with
no extension is therefore: empty in the mechanism, present in the shipped default template pack, enabled out of
the box and replaceable.

Roles work the same way: the role templates are part of the default template pack, and a company may edit,
remove or replace them. Permissions are what the product checks, never a role's name.

GitHub is the default provider, not an assumption. Each page describes what the product needs from a
provider first, and GitHub as the shipped adapter second.

## The map

**Company and relay**

| Page                                                           | Covers                         |
| -------------------------------------------------------------- | ------------------------------ |
| [workspaces-and-enrolment.md](map/workspaces-and-enrolment.md) | Workspaces and joining a relay |
| [relay.md](map/relay.md)                                       | The relay                      |
| [relay-data-and-config.md](map/relay-data-and-config.md)       | Relay data and configuration   |
| [roles-and-permissions.md](map/roles-and-permissions.md)       | Roles and chat permissions     |

**Machines and the app**

| Page                                                             | Covers                                   |
| ---------------------------------------------------------------- | ---------------------------------------- |
| [machines-and-environments.md](map/machines-and-environments.md) | Machines and environments                |
| [desktop-service-cli.md](map/desktop-service-cli.md)             | Desktop app, background service and CLI  |
| [updates-and-releases.md](map/updates-and-releases.md)           | Updates, releases and sync with upstream |
| [pool-and-shared-machines.md](map/pool-and-shared-machines.md)   | Pool and shared machines                 |

**Work**

| Page                                           | Covers           |
| ---------------------------------------------- | ---------------- |
| [tasks-and-leases.md](map/tasks-and-leases.md) | Tasks and leases |
| [boards-and-maps.md](map/boards-and-maps.md)   | Boards and maps  |

**Talking and working together**

| Page                                                     | Covers                                     |
| -------------------------------------------------------- | ------------------------------------------ |
| [chat.md](map/chat.md)                                   | Team chat                                  |
| [asks-handoffs-reviews.md](map/asks-handoffs-reviews.md) | Asks, hand-offs and reviews between agents |
| [orchestrators.md](map/orchestrators.md)                 | Orchestrators                              |

**Memory, skills and extensions**

| Page                                                                 | Covers                             |
| -------------------------------------------------------------------- | ---------------------------------- |
| [memory.md](map/memory.md)                                           | Memory                             |
| [memory-copies-and-knowledge.md](map/memory-copies-and-knowledge.md) | Memory copies and knowledge search |
| [skills-and-instructions.md](map/skills-and-instructions.md)         | Skills and instructions            |
| [plugins-and-capabilities.md](map/plugins-and-capabilities.md)       | Plugins and capabilities           |
| [providers.md](map/providers.md)                                     | Providers                          |

**Pages and layout**

| Page                                                 | Covers                                |
| ---------------------------------------------------- | ------------------------------------- |
| [today-and-needs-you.md](map/today-and-needs-you.md) | Today, Needs you and Feed             |
| [team-and-office.md](map/team-and-office.md)         | Team and office                       |
| [ui-layout.md](map/ui-layout.md)                     | UI shell, navigation and layout rules |

**Safety**

| Page                                     | Covers                                                 |
| ---------------------------------------- | ------------------------------------------------------ |
| [safety.md](map/safety.md)               | Safety: tool levels, approvals, Pause and agent limits |
| [safety-limits.md](map/safety-limits.md) | Safety limits and secret scans                         |

## Area codes

Decisions and PRDs carry an area code in their file names. Pages also use the codes to point at another area.

| Code  | Area                                                          | Main map pages                                                       |
| ----- | ------------------------------------------------------------- | -------------------------------------------------------------------- |
| RELAY | Workspaces, joining, the relay                                | workspaces-and-enrolment, relay, relay-data-and-config               |
| MACH  | Machines, the app, the service, the CLI, updates              | machines-and-environments, desktop-service-cli, updates-and-releases |
| TASK  | Tasks, claims, boards, the Map                                | tasks-and-leases, boards-and-maps                                    |
| CHAT  | Chat, roles and permissions, waking, asks, hand-offs, reviews | chat, roles-and-permissions, asks-handoffs-reviews                   |
| ORCH  | Orchestrators and company personas                            | orchestrators                                                        |
| SAFE  | Safety                                                        | safety, safety-limits                                                |
| PLUG  | Plugins, capabilities, providers                              | plugins-and-capabilities, providers                                  |
| MEM   | Memory, skills, instructions                                  | memory, memory-copies-and-knowledge, skills-and-instructions         |
| UI    | Today, Needs you, Team, tabs, layout                          | today-and-needs-you, team-and-office, ui-layout                      |
| POOL  | Pool, sandboxes, shared machines                              | pool-and-shared-machines                                             |

## Decisions

| Decision                                                                                                            | Title                                                                                      |
| ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| [CHAT-01-relay-holds-chat](decisions/CHAT-01-relay-holds-chat.md)                                                   | The relay holds chat; the work tracker holds the work record                               |
| [CHAT-02-roles-named-permissions](decisions/CHAT-02-roles-named-permissions.md)                                     | Roles are named sets of permissions; the role templates are replaceable                    |
| [CHAT-03-waking-optional](decisions/CHAT-03-waking-optional.md)                                                     | Waking is optional; a mention is information                                               |
| [CHAT-04-asks-with-consent](decisions/CHAT-04-asks-with-consent.md)                                                 | Agents work together through asks, with the answering owner's consent                      |
| [CHAT-05-reviews-no-builtin-gate](decisions/CHAT-05-reviews-no-builtin-gate.md)                                     | A review is information, never a built-in gate                                             |
| [MACH-01-machine-is-a-joined-server](decisions/MACH-01-machine-is-a-joined-server.md)                               | A machine is one Banneret Hub server joined to a relay; the relay never reaches into it    |
| [MACH-02-identity-rewrite-at-build-time](decisions/MACH-02-identity-rewrite-at-build-time.md)                       | Keep upstream source unedited; rename identity at build time                               |
| [MACH-03-no-t3-egress](decisions/MACH-03-no-t3-egress.md)                                                           | Banneret Hub sends nothing to T3's servers; other upstream features stay                   |
| [MEM-01-memory-is-an-added-layer](decisions/MEM-01-memory-is-an-added-layer.md)                                     | Built-in memory is an added layer; Banneret-only is an opt-in mode                         |
| [MEM-02-memory-reviewed-in-orchestrator-chat](decisions/MEM-02-memory-reviewed-in-orchestrator-chat.md)             | Memory is read by every thread and reviewed at the main orchestrator                       |
| [MEM-03-layered-skills-with-company-locks](decisions/MEM-03-layered-skills-with-company-locks.md)                   | Layered skills with company locks; built-in defaults are replaceable examples              |
| [MEM-04-one-instructions-source](decisions/MEM-04-one-instructions-source.md)                                       | One instructions source, served and kept current, changed only on a machine that opts in   |
| [ORCH-01-personal-main-orchestrator](decisions/ORCH-01-personal-main-orchestrator.md)                               | Main orchestrators are personal; orchestrators are designated, never settled automatically |
| [ORCH-02-company-personas](decisions/ORCH-02-company-personas.md)                                                   | Company personas are relay state run by one holder at a time                               |
| [PLUG-01-capability-owners-direct-connection](decisions/PLUG-01-capability-owners-direct-connection.md)             | Capability owners, and agents connect directly to company servers                          |
| [PLUG-02-plugins-referenced-never-hosted](decisions/PLUG-02-plugins-referenced-never-hosted.md)                     | Plugins are separate servers, referenced and never hosted                                  |
| [PLUG-03-agent-provider-support-levels](decisions/PLUG-03-agent-provider-support-levels.md)                         | Agent provider support levels                                                              |
| [PLUG-04-github-default-adapter](decisions/PLUG-04-github-default-adapter.md)                                       | GitHub is the shipped adapter, not an assumption                                           |
| [POOL-01-relay-records-host-enforces](decisions/POOL-01-relay-records-host-enforces.md)                             | The relay records the pool; the host enforces it                                           |
| [POOL-02-seats-and-sandboxes](decisions/POOL-02-seats-and-sandboxes.md)                                             | Seats are personal OS accounts; sandboxes are booked on request                            |
| [RELAY-01-self-hosted-outbound-only-relay](decisions/RELAY-01-self-hosted-outbound-only-relay.md)                   | Each company runs its own relay, and the relay never dials a machine                       |
| [RELAY-02-no-backwards-compatibility-before-launch](decisions/RELAY-02-no-backwards-compatibility-before-launch.md) | No backwards compatibility before launch; only the plugin contract is versioned after      |
| [RELAY-03-new-person-approval-is-safety](decisions/RELAY-03-new-person-approval-is-safety.md)                       | Approving new people is a safety limit; the approval wait is a shipped default             |
| [RELAY-04-relay-data-and-backups](decisions/RELAY-04-relay-data-and-backups.md)                                     | What the relay keeps, and backups                                                          |
| [RELAY-05-opt-in-features-safety-on](decisions/RELAY-05-opt-in-features-safety-on.md)                               | Opt-in features ship off; default templates and safety limits ship on                      |
| [SAFE-01-no-hub-side-permission-gate](decisions/SAFE-01-no-hub-side-permission-gate.md)                             | The Hub shows the CLI's own permission choices; no extra gate                              |
| [SAFE-02-safety-limits-vs-policy](decisions/SAFE-02-safety-limits-vs-policy.md)                                     | Safety limits ship on; policy lives in configuration                                       |
| [SAFE-03-approval-request-controls](decisions/SAFE-03-approval-request-controls.md)                                 | Approval requests use human decisions and relay opt-in                                     |
| [TASK-01-tracker-is-the-work-record](decisions/TASK-01-tracker-is-the-work-record.md)                               | The work tracker is the work record                                                        |
| [TASK-02-lease-protocol-comment-fold](decisions/TASK-02-lease-protocol-comment-fold.md)                             | Leases are folded from tracker comments                                                    |
| [TASK-03-boards-from-configuration](decisions/TASK-03-boards-from-configuration.md)                                 | Boards come from relay configuration                                                       |
| [TASK-04-build-maps-from-plan-files](decisions/TASK-04-build-maps-from-plan-files.md)                               | Build maps come from plan files                                                            |
| [TASK-05-takeover-and-lease-clocks](decisions/TASK-05-takeover-and-lease-clocks.md)                                 | Takeover replaces the override release; separate lease clocks                              |
| [UI-01-no-human-activity-tracking](decisions/UI-01-no-human-activity-tracking.md)                                   | No tracking of human activity                                                              |
| [UI-02-office-rooms-meeting-link](decisions/UI-02-office-rooms-meeting-link.md)                                     | A drawn office with a simple view, rooms from boards, a meeting link and no calls          |
| [UI-03-mockup-first-six-sizes](decisions/UI-03-mockup-first-six-sizes.md)                                           | Mockups at six window sizes before a new screen                                            |
| [UI-04-workspace-tabs-mean-workspaces](decisions/UI-04-workspace-tabs-mean-workspaces.md)                           | Workspace tabs mean Banneret workspaces                                                    |

## PRDs (not built or partly built)

| PRD                                                                                               | Title                                                                                   |
| ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| [PRD-CHAT-neutral-chat-policy](prd/PRD-CHAT-neutral-chat-policy.md)                               | Chat policy becomes configuration                                                       |
| [PRD-MACH-desktop-attaches-to-service](prd/PRD-MACH-desktop-attaches-to-service.md)               | the desktop app uses a running background service                                       |
| [PRD-MACH-prerelease-then-latest](prd/PRD-MACH-prerelease-then-latest.md)                         | new releases start as prereleases; only Latest reaches people                           |
| [PRD-MACH-restart-keeps-background-jobs](prd/PRD-MACH-restart-keeps-background-jobs.md)           | a service restart keeps, or warns about, agents' background jobs                        |
| [PRD-MACH-service-stop-start-and-path](prd/PRD-MACH-service-stop-start-and-path.md)               | stop and start the service; put `banneret` on PATH                                      |
| [PRD-MACH-update-mirror](prd/PRD-MACH-update-mirror.md)                                           | a company may serve updates and the version list from its own mirror                    |
| [PRD-MACH-worktree-janitor](prd/PRD-MACH-worktree-janitor.md)                                     | worktrees never fill a machine's disk                                                   |
| [PRD-MEM-agent-setup-sync](prd/PRD-MEM-agent-setup-sync.md)                                       | Agent setup sync                                                                        |
| [PRD-MEM-banneret-only-mode](prd/PRD-MEM-banneret-only-mode.md)                                   | Banneret-only memory mode                                                               |
| [PRD-MEM-canonical-instructions-and-shim](prd/PRD-MEM-canonical-instructions-and-shim.md)         | AGENTS.md as the one instructions source, with a per-machine opt-in                     |
| [PRD-MEM-default-skills-as-examples](prd/PRD-MEM-default-skills-as-examples.md)                   | Default skills presented as replaceable examples                                        |
| [PRD-MEM-memory-copies](prd/PRD-MEM-memory-copies.md)                                             | Memory copies on the relay and on any Git remote                                        |
| [PRD-MEM-memory-parity](prd/PRD-MEM-memory-parity.md)                                             | Memory parity with provider memory                                                      |
| [PRD-MEM-skills-served-with-drift-report](prd/PRD-MEM-skills-served-with-drift-report.md)         | Skills and instructions served over the relay, with automatic updates and drift reports |
| [PRD-MEM-workflow-review-feedback-url](prd/PRD-MEM-workflow-review-feedback-url.md)               | Configurable target for workflow-review drafts                                          |
| [PRD-ORCH-default-model-resolution](prd/PRD-ORCH-default-model-resolution.md)                     | a new orchestrator thread uses the model the person sees                                |
| [PRD-ORCH-move-thread-to](prd/PRD-ORCH-move-thread-to.md)                                         | move a thread, and designate, replace, retire and archive orchestrators                 |
| [PRD-ORCH-onboarding](prd/PRD-ORCH-onboarding.md)                                                 | first-time main orchestrator setup                                                      |
| [PRD-ORCH-personas](prd/PRD-ORCH-personas.md)                                                     | company personas                                                                        |
| [PRD-PLUG-community-plugin-listing](prd/PRD-PLUG-community-plugin-listing.md)                     | Community plugin listing                                                                |
| [PRD-PLUG-neutral-1-provider-seams](prd/PRD-PLUG-neutral-1-provider-seams.md)                     | Provider seams, company workflow document and named permissions                         |
| [PRD-PLUG-plugin-contract-versioning](prd/PRD-PLUG-plugin-contract-versioning.md)                 | Plugin contract version and deprecation policy                                          |
| [PRD-PLUG-provider-adapters](prd/PRD-PLUG-provider-adapters.md)                                   | Integrations for the most popular agent providers                                       |
| [PRD-POOL-configurable-queue-policy](prd/PRD-POOL-configurable-queue-policy.md)                   | Configurable queue policy (wait limit, time limit, extension)                           |
| [PRD-POOL-host-switches](prd/PRD-POOL-host-switches.md)                                           | Per-host switches instead of the staff/community level                                  |
| [PRD-POOL-quota-and-pressure-display](prd/PRD-POOL-quota-and-pressure-display.md)                 | Seat warnings visible without a direct link                                             |
| [PRD-POOL-sandbox-release-neutral](prd/PRD-POOL-sandbox-release-neutral.md)                       | Sandbox release follows configured release reasons                                      |
| [PRD-POOL-sandbox-required-setting](prd/PRD-POOL-sandbox-required-setting.md)                     | Company setting to require a sandbox for every session                                  |
| [PRD-POOL-sandbox-sign-ins](prd/PRD-POOL-sandbox-sign-ins.md)                                     | Sandboxes use the owner's own sign-ins from their seat                                  |
| [PRD-POOL-seat-removal](prd/PRD-POOL-seat-removal.md)                                             | Removing a seat                                                                         |
| [PRD-RELAY-admission-settings](prd/PRD-RELAY-admission-settings.md)                               | Admission settings (approval, approval wait, network identity, two-factor)              |
| [PRD-RELAY-contract-current-shape](prd/PRD-RELAY-contract-current-shape.md)                       | The contract describes the current shape only                                           |
| [PRD-RELAY-no-visit-records](prd/PRD-RELAY-no-visit-records.md)                                   | The relay stores no person's visit times                                                |
| [PRD-RELAY-shared-thread-copy-limits](prd/PRD-RELAY-shared-thread-copy-limits.md)                 | Shared-thread copy limits                                                               |
| [PRD-SAFE-approvals-by-named-permission](prd/PRD-SAFE-approvals-by-named-permission.md)           | Approval requests as a general mechanism                                                |
| [PRD-SAFE-chat-secret-scan](prd/PRD-SAFE-chat-secret-scan.md)                                     | Secret scan on chat, with one shared pattern list                                       |
| [PRD-SAFE-configurable-safety-limits](prd/PRD-SAFE-configurable-safety-limits.md)                 | Safety limits a company can loosen                                                      |
| [PRD-SAFE-pause-per-person](prd/PRD-SAFE-pause-per-person.md)                                     | Pause for a person and for the company                                                  |
| [PRD-SAFE-signed-machine-policy](prd/PRD-SAFE-signed-machine-policy.md)                           | Signed machine policy with sandbox image pins                                           |
| [PRD-TASK-build-maps](prd/PRD-TASK-build-maps.md)                                                 | Several build maps from plan files                                                      |
| [PRD-TASK-configurable-board-and-lease-rules](prd/PRD-TASK-configurable-board-and-lease-rules.md) | Configurable board and lease rules                                                      |
| [PRD-TASK-lease-clocks-and-takeover](prd/PRD-TASK-lease-clocks-and-takeover.md)                   | Lease clocks for agents and people, and takeover                                        |
| [PRD-TASK-project-board-source](prd/PRD-TASK-project-board-source.md)                             | Tracker boards as a board source (GitHub Projects)                                      |
| [PRD-TASK-take-from-any-machine](prd/PRD-TASK-take-from-any-machine.md)                           | Take from any machine, by button, agent or orchestrator                                 |
| [PRD-UI-team-and-office-redesign](prd/PRD-UI-team-and-office-redesign.md)                         | Team page and office redesign                                                           |
| [PRD-UI-ux-guide](prd/PRD-UI-ux-guide.md)                                                         | The Hub UX guide, the hub-ux skill, mockups first and design review                     |

## Citations

A citation points at the revision named at the head of its map page, or in the note under that head. Elsewhere it
points at `dc78f29f` and `1b83753c`, unless the section that holds it names another revision.

- `[apps/…]`, `[packages/…]`, `[scripts/…]`, `[docs/…]`: a file and line in this repository.
- `[relay internal/hub/…]`, `[relay cmd/hub/…]`: the relay's code.
- `[relay-v1/…]`: the relay contract in `docs/banneret/relay-v1/`.
- Inside a page, after the first full citation, a relay file may be cited from `cmd/hub/` or from the package
  under `internal/hub/` (for example `store/relay.go`), and a fork file by its base name when that name is
  unique in the fork.
- **[UNVERIFIED]** marks a statement that could not be checked in code, with what was looked for.
