# PRD-MEM: Skills and instructions served over the relay, with automatic updates and drift reports

## Status

Approved PRD · 2026-12-01. Partly built.

## Current behaviour

- Built: the Hub reads the company layer from `GET /relay/v1/skills` on every catalog call when the relay
  advertises `skills.registry: true` [apps/server/src/banneret/skills/catalog.ts:76-96]; the contract defines it
  [docs/banneret/relay-v1/README.md:32].
- Not built on the relay: relay `1b83753c` has no skills route and does not advertise the registry (no skills
  code in `internal/hub/enrolment`, `internal/hub/config` or `cmd/hub`).
- Not built: instructions are not served. `bundle.changed` exists in the contract and the relay can emit it
  [relay internal/hub/enrolment/events.go:336-339], but the only caller is the conformance hook
  [relay internal/hub/enrolment/conformance.go:307]. The Hub ignores it [apps/server/src/banneret/relay/RelayFeed.ts:1021-1023]
  and never reports `bundleSha` in activity facts.
- Not built: no local setup on machines, no automatic update between turns, no drift report.

## Requirements

- R1. The relay serves the company's skills and instructions as one versioned set identified by a content hash
  (the **setup bundle**). It holds no secrets. Admins edit it; every company skill may carry a lock.
- R2. The relay emits `bundle.changed {at, bundleSha}` when the set changes. The Hub reports the installed
  `bundleSha` in its activity facts.
- R3. Without local setup, Hub chats read the served set live over MCP (as the skill catalog does today).
- R4. On a machine that opted in to local setup (see
  [PRD-MEM-canonical-instructions-and-shim](PRD-MEM-canonical-instructions-and-shim.md) R1), the Hub installs the
  set into the provider's files and updates it automatically between turns, never during one. It checks the
  hash before writing.
- R5. A file changed locally is never overwritten. It is reported as **drift** with the difference; the person
  keeps theirs or takes the latest.
- R6. The relay and the Hub show each machine's state: up to date, updating, outdated, changed on this machine.

| Machine setup state     | Event                            | Next                                              |
| ----------------------- | -------------------------------- | ------------------------------------------------- |
| up to date              | `bundle.changed` with a new hash | outdated                                          |
| outdated                | current turn ends                | updating, then up to date (hash verified)         |
| outdated / up to date   | a managed file is edited locally | changed on this machine (drift card)              |
| changed on this machine | person takes the latest          | updating                                          |
| changed on this machine | person keeps theirs              | changed on this machine (reported, not rewritten) |
| updating                | hash check fails                 | outdated; nothing written                         |

## Acceptance criteria

1. A company publishes a new skill; within one event a Hub chat lists it with `banneret_skills_list`.
2. On an opted-in machine, a running turn finishes on the old set and the next turn uses the new one.
3. A locally edited managed file is reported as drift and is unchanged after the update; "take the latest"
   replaces it.
4. A tampered set (hash mismatch) is refused.
5. A machine that never opted in has no provider file changed.
6. The relay's Team or machine view shows each machine's setup state.

## Mechanism vs default

Serving, events and drift reports are mechanisms. Local setup is off per machine (safety). Which skills a
company ships is its configuration.

## Out of scope

Persona bundles and their exact-version rule ([orchestrators](../map/orchestrators.md)); the hook adapter.

## Open points

- Whether the set lives in a company Git repository read by the relay or in relay storage edited by admins.
  The rule in [MEM-04](../decisions/MEM-04-one-instructions-source.md) says only "served over the relay".
- A periodic check interval besides events (an earlier design named 6 hours; never approved).

## Folds into

[map/skills-and-instructions.md](../map/skills-and-instructions.md).
