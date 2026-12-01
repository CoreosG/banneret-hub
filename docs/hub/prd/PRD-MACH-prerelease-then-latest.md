# PRD-MACH-prerelease-then-latest: new releases start as prereleases; only Latest reaches people

## Status

Approved PRD · 2026-12-01. Partly built.

## Current behaviour

- The daily sync calls the release workflow through `workflow_call` with `ref` only. The `prerelease` input exists
  only for a manual run, so a sync release is published as Latest [.github/workflows/banneret-sync.yml:192-201;
  .github/workflows/banneret-release.yml:20-30, 297].
- The desktop app on the stable track skips GitHub prereleases [apps/desktop/src/updates/DesktopUpdates.ts:579-581].
  `install.sh` uses `releases/latest`, which also skips them [scripts/banneret/make-install-scripts.mjs:18].
- `banneret update` and the update dialog's version lookup decode only `tag_name` and `draft` from the GitHub API
  [apps/server/src/cli/update.ts:64-69; apps/server/src/banneret/releaseLookup.ts:9-11]. Fork versions carry no
  track suffix, so every fork release reads as stable [packages/shared/src/cliRelease.ts:88-91]. The newest
  non-draft release wins, prerelease or not [cliRelease.ts:140-152].
- So a published prerelease is offered to remote servers and CLI updates while desktop apps stay on Latest.
- No workflow promotes a prerelease to Latest; promotion is a manual step on the release (GitHub's "Set as the
  latest release", or `gh release edit --prerelease=false --latest`) [.github/workflows/banneret-release.yml;
  .github/workflows/banneret-sync.yml].
- An exact version (`banneret update 0.1.1308`, or a pick in the dialog) installs that version without a "latest"
  lookup, prerelease or not [apps/server/src/cli/update.ts:383-393; apps/server/src/banneret/releaseLookup.ts:35-36].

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

## Open points

None.

## Folds into

[map/updates-and-releases.md](../map/updates-and-releases.md), sections Release states and Update sources.

## Sources

banneret-sync.yml; banneret-release.yml; update.ts:64-108; releaseLookup.ts; cliRelease.ts; DesktopUpdates.ts:575-591.
