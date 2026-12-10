# Banneret Hub: rules for contributors and their agents

Banneret Hub is a public fork of T3 Code. This page is the fork's own guidance. Upstream's guidance in the
repository's `AGENTS.md` still applies unless this page says otherwise.

## The fork is a thin patch layer

- New behaviour goes in new files under `apps/*/src/banneret/`, `packages/banneret-*` and `scripts/banneret/`,
  with one-line hooks into upstream files. Read [maintaining.md](maintaining.md) before touching an upstream file.
- Use source edits for upstream call sites. Build-time and test-time source substitutions are reserved for the existing brand plugin.
- Keep T3 Code's visual identity.

## The documents are the product's system map

`docs/hub/INDEX.md` is the entry page. It holds the folder's rules, including the record format, and wins where
this page or a skill differs.

| Path                      | Holds                                                                                |
| ------------------------- | ------------------------------------------------------------------------------------ |
| `docs/hub/map/`           | What each part is, how it behaves, how it interacts. Current state only. Read first. |
| `docs/hub/glossary.md`    | One meaning per term.                                                                |
| `docs/hub/decisions/`     | Why, boundaries, rejected options.                                                   |
| `docs/hub/prd/`           | Changes that are not fully built. Each says whether it is approved.                  |
| `docs/banneret/relay-v1/` | The relay contract.                                                                  |

- A behaviour change updates the map page in the same pull request. Write `Map: docs/hub/map/<page>.md` or
  `No behaviour change: <reason>` on its own line in the pull request description.
- New behaviour starts from an approved PRD. When it ships, its content moves into the map and the PRD is
  archived.
- While the company has a single approver, merging after CI passes is the approval. Review-based approval applies
  once there are other contributors.
- Review gating, if a company wants it, belongs in its own repository or GitHub branch protection.
- No raw messages from anyone in the documents.
- No tasks, plans or status in the documents. Those are issues.

## Skills

Skills for contributors are in `.agents/skills/`.

| Skill              | Use it to                                                                             |
| ------------------ | ------------------------------------------------------------------------------------- |
| `hub-docs`         | Read and change the product documents.                                                |
| `hub-ux`           | Plan, build or review screens.                                                        |
| `kb-research`      | Find what is true before you plan, answer, build or review.                           |
| `kb-update`        | Change the documents when behaviour, a PRD, a decision or a term changes.             |
| `audit-and-verify` | Run an audit, or check another agent's findings, when an audit is the work asked for. |

`.agents/skills.lock.json` lists the shared skills. A check fails when one of them changes without its lock entry.

## Long jobs

Background processes an agent starts from a thread (`tmux`, `nohup`, `&`) end when the service restarts. A job that
must survive runs as its own job:

- Linux and Windows: `banneret job run <name> -- <command…>`, then `banneret job list` and `banneret job stop <name>`.
  Keep the command in the foreground, because the job ends when the command does.
- macOS: a launchd job.

## Product principles

- **Mechanisms, not policy.** Product code holds no policy value. Rules, numbers and role names live in
  configuration or in the default template pack, which is enabled out of the box and replaceable. Safety limits
  ship on. "Kinds of rule" in `docs/hub/INDEX.md` has the full list.
- **The shipped provider is a default.** Tasks, change requests, checks, identity and repository access go
  through the provider seam. No literal organisation, repository, branch or label names in product code.
- **Plugins by reference.** The community listing holds a name, a publisher, a repository and a version. Never
  copy plugin code into this repository.
- **Solo is safe.** A Solo workspace never contacts a relay. Nothing may assume a company, tasks, leases or
  memory are present; check the capability first.
- **Any provider.** Do not assume a particular agent provider.
- **No tracking of people.** Presence is what a person sets.
- **No backwards compatibility before the public launch.** Replace outright.

## Before you build UI

Load the `hub-ux` skill. A new screen or a big change needs an approved mockup at the six viewport sizes first.
Layout tests use `forEachViewport`.

## Pull requests in this fork

- Features are welcome here; the "bug fixes only" line in upstream's pull request template does not apply to this
  fork.
- Screens are English-only plain strings.
- A release is published as a prerelease first.
