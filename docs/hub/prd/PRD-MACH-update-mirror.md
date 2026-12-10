# PRD-MACH-update-mirror: a company may serve updates and the version list from its own mirror

## Status

Approved PRD · 2026-12-01. Built; off unless a managed policy names a mirror.

## Current behaviour

R1–R7 ship: see [map/updates-and-releases.md](../map/updates-and-releases.md), "Update sources".

## Requirements

- **R1 (mechanism).** Managed policy `limits.updates.feedUrl` names a company update mirror for updates and the
  version list. When set, the desktop feed, `banneret update`, the update dialog's version lookup and the CLI
  downloads all use it. The installers, which run before any policy exists, take `BANNERET_RELEASE_BASE_URL` (R4).
- **R2 (mechanism).** The mirror follows the GitHub release layout upstream documents: feed files (`latest*.yml`)
  and installers at the root; `t3-*` archives and `SHA256SUMS` under `v<version>/` [managed-policy.md:126].
- **R3 (mechanism).** The version list comes from the mirror's feed file for the platform and track, as upstream's
  `resolveMirrorVersion` already does for the CLI [apps/server/src/cli/update.ts:110-148]. A mirror has no preview
  builds.
- **R4 (mechanism).** The installers accept `BANNERET_RELEASE_BASE_URL` again.
- **R5 (safety).** A file from a mirror is installed only when its checksum matches `SHA256SUMS` from the same
  mirror, as for GitHub downloads. Error text never shows the mirror URL, which can hold a token
  [update.ts:126-128].
- **R6 (default).** No mirror is set. Updates come from the fork's GitHub releases.
- **R7 (safety).** The egress checks still fail on any T3 destination; a mirror URL is configuration, not shipped
  code.

## Acceptance criteria

1. With `feedUrl` set in managed policy, the desktop app, `banneret update` and the update dialog make no request
   to `github.com` or `api.github.com` for versions or files.
2. A mirror whose `latest.yml` names `0.1.1308` makes the update dialog offer `0.1.1308`.
3. A tampered archive on the mirror is refused with a checksum error.
4. With no policy, behaviour equals today's.
5. `egress/bundles.mjs` and `egress/runtime.mjs` still pass.

## Mechanism vs default

R1–R5 are mechanisms. R6 is the shipped default. R5 and R7 are safety limits.

## Out of scope

- Signing releases with a fork key (no key exists; releases are unsigned).
- Hosting a mirror.

## Settled points

- A mirror may carry the release notes the desktop shows. They are optional; the desktop shows none when they
  are missing.
- Agent decision, pending review: an installed app takes a mirror only from managed policy; `BANNERET_RELEASE_BASE_URL` is read by the installers alone.
- Agent decision, pending review: the installers refuse a mirror that is not https, as the policy field already does.
- Agent decision, pending review: the desktop sends the policy's mirror URL, with any credential in it, to the SSH hosts it sets up so they download from it too.
- Agent decision, pending review: a mirror has an exact version when `v<version>/SHA256SUMS` answers.
- Agent decision, pending review: the installers keep asking GitHub for the newest version; a closed network sets `BANNERET_VERSION`.

## Open points

None.

## Folds into

[map/updates-and-releases.md](../map/updates-and-releases.md), section Update sources.

## Sources

managedUpdates.ts; egress/brand.mjs:51-67; make-install-scripts.mjs; cliRelease.ts; releaseLookup.ts; update.ts:75-148.
