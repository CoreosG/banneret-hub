# PRD-MACH-prerelease-then-latest: new releases start as prereleases; only Latest reaches people

## Status

Approved PRD · 2026-12-01. Built behind two switches that are off by default.

## Current behaviour

R1, R2 and R4 ship, off by default: see [map/updates-and-releases.md](../map/updates-and-releases.md), "Release
states". Turning them on is the repository variable `BANNERET_PRERELEASE_FIRST` and, on each machine,
`BANNERET_SKIP_PRERELEASES` [docs/banneret/maintaining.md].

## Requirements

- **R1 (default).** Every release made by the sync job is a prerelease.
- **R2 (default).** A manual release run defaults to prerelease (today the default is `false`
  [.github/workflows/banneret-release.yml:20-24]).
- R3. (Removed: already ships; see Current behaviour and [map/updates-and-releases.md](../map/updates-and-releases.md),
  "Release states".)
- **R4 (mechanism).** Every lookup of "latest" skips GitHub prereleases: `banneret update`, the update dialog's
  version lookup, and any other caller of `newestCliReleaseVersion`.
- R5. (Removed: already ships; see Current behaviour.)

## Acceptance criteria

1. After a clean upstream merge, the new release shows "Pre-release" on GitHub.
2. With Latest `0.1.1307` and prerelease `0.1.1308`, `banneret update` on a `0.1.1307` service says it is up to date.
3. In the same state, the update dialog offers no server update.
4. `banneret update 0.1.1308` installs `0.1.1308`.
5. After promotion, all three paths offer `0.1.1308`.

## Mechanism vs default

R1 and R2 are the fork's default release practice; R4 is a mechanism.

## Out of scope

- Who tests a prerelease and how (each company's process).

## Settled points

- Agent decision, pending review: prerelease-first releases are off until the repository variable `BANNERET_PRERELEASE_FIRST` is `true`, so the running machines keep updating as before.
- Agent decision, pending review: `banneret update` and the update dialog skip prereleases only where `BANNERET_SKIP_PRERELEASES` is set.
- Agent decision, pending review: while `BANNERET_PRERELEASE_FIRST` is on, a manual run cannot publish straight to Latest; a person promotes it.
- Agent decision, pending review: only the stable track skips prereleases, since nightly and preview builds are GitHub prereleases.
- Owner decision, 2026-12-11: no Hub work targets the [native phone apps](../map/desktop-service-cli.md#phones), so their version lookups get no switch. This is not a gap.

## Open points

None.

## Folds into

[map/updates-and-releases.md](../map/updates-and-releases.md), sections Release states and Update sources.

## Sources

banneret-sync.yml; banneret-release.yml; update.ts:64-108; releaseLookup.ts; cliRelease.ts; DesktopUpdates.ts:575-591.
