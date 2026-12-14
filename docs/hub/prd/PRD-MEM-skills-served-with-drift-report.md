# PRD-MEM: Skills and instructions served over the relay, with automatic updates and drift reports

## Status

Approved PRD · 2026-12-01. Partly built: the Hub side of R2, R4, R5 and R6, with their screens.

## Current behaviour

- Built: the Hub reads the company layer from `GET /relay/v1/skills` on every catalog call when the relay
  advertises `skills.registry: true` [apps/server/src/banneret/skills/catalog.ts:76-96] (R3).
- Built, off until the person turns it on for the machine: preview, install, update between turns, hash check,
  drift report, take latest, keep mine and turn off, in Settings → Agent setup sync. The installed `bundleSha`
  and the machine's setup state go to the relay. Behaviour and states:
  [map/skills-and-instructions.md](../map/skills-and-instructions.md#served-skills-on-a-machine).
- Built in the fake relay only: `bundleSha` on `GET /skills`, an admin edit that emits `bundle.changed`, and
  `setup` on `GET /machines`.
- Not built on the live relay (follow-up): relay storage for the skills with an admin edit, `bundleSha`,
  `bundle.changed` on a real change, and `setup` on the facts and machine routes.
- Built: the Team page's [Setup view](../map/team-and-office.md#setup-view) of each machine's state (R6).
- Not built: instructions in the set (they wait for
  [PRD-MEM-canonical-instructions-and-shim](PRD-MEM-canonical-instructions-and-shim.md)).
- Built for opted-in providers: setup sync skips locked company skills even before the Hub installs them.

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

## Settled points

- The set lives in relay storage that admins edit.

## Decisions pending review

- Agent decision, pending review: no periodic check; the Hub checks when the relay stream opens, on `bundle.changed` and `reset`, and when a turn ends.
- Agent decision, pending review: the set is the company skill catalog; instructions join it with the canonical instructions work.
- Agent decision, pending review: `bundleSha` is the first 40 hex characters of SHA-256, keeping the contract's 40-character field.
- Agent decision, pending review: writes wait until no turn is running anywhere on the machine, not only for the provider concerned.
- Agent decision, pending review: one company per machine installs, because provider skill folders are personal and shared by every workspace.
- Agent decision, pending review: a skill that grants itself tools, adds hooks or runs a command is never installed locally, with no approval path yet.
- Agent decision, pending review: turning it off restores what was there before; leaving the company stops writes and keeps the installed files.
- Agent decision, pending review: skills go to the providers installed when the person turns it on; turning it on again picks up a new one.
- Agent decision, pending review: "keep mine" is remembered against the served text, so a newer version of that skill asks again; backups are not pruned.
- Agent decision, pending review: a same-name skill the person already had is replaced on turning it on only when the preview listed it as Replace, after a backup (the approved screen says so).

## Folds into

[map/skills-and-instructions.md](../map/skills-and-instructions.md).
