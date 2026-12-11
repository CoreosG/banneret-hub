# Updates, releases and sync with upstream

**Status:** Approved · 2026-12-01

> Reflects fork `3435387e59` and relay `10097e3ab`. Map = shipped and approved.

## What it is

Banneret Hub is upstream T3 Code plus a thin layer of fork changes. A daily job merges the newest upstream stable
tag. A release workflow builds the desktop apps and CLI archives and publishes a GitHub release of
`CoreosG/banneret-hub`. Installed apps, services and remote servers update from those releases.

The fork sends nothing to T3's servers. Build-time rewrites remove T3's analytics, hosted app, T3 Connect keys
and release sources, and CI scans every build for upstream destinations.

## Parts

| Part                                 | Where it lives                                                                                                          |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| Upstream pin                         | `scripts/banneret/UPSTREAM_TAG` (today `v0.1.13`)                                                                       |
| Version number                       | `scripts/banneret/next-version.mjs`                                                                                     |
| Sync job                             | `.github/workflows/banneret-sync.yml`                                                                                   |
| Release job                          | `.github/workflows/banneret-release.yml` (builds through upstream's `release-desktop.yml`)                              |
| Patch-layer report                   | `scripts/banneret/hook-budget.mjs`                                                                                      |
| Egress rewrite and checks            | `scripts/banneret/egress/brand.mjs`, `bundles.mjs`, `runtime.mjs`, `probe.cjs`; `.github/workflows/banneret-egress.yml` |
| Installer generator                  | `scripts/banneret/make-install-scripts.mjs`                                                                             |
| Desktop updater                      | `apps/desktop/src/updates/DesktopUpdates.ts` (electron-updater)                                                         |
| Server and CLI update                | `apps/server/src/cli/update.ts`, the service launcher, `docs/internals/07_server-updates.md`                            |
| Version lookup for the update dialog | `apps/server/src/banneret/releaseLookup.ts` (RPC `serverGetNpmRelease`, [apps/server/src/ws.ts:2818])                   |
| Release source and prerelease switch | `apps/server/src/banneret/releaseSource.ts`                                                                             |
| Update dialog                        | `apps/web/src/banneret/UpdateHubVersion.tsx`, `updateSelection.ts`                                                      |

## Behaviour

### Version scheme

Upstream `X.Y.Z` ships as `X.Y.(Z*100 + n)`, where `n` counts fork releases on that base
[scripts/banneret/next-version.mjs:1-4]. Example: upstream `0.1.13` gives `0.1.1300`, `0.1.1301` … `0.1.1307`.

| Rule                  | Value                                                                   | Source                             |
| --------------------- | ----------------------------------------------------------------------- | ---------------------------------- |
| `UPSTREAM_TAG` format | `vX.Y.Z`, stable only, else the script throws                           | [next-version.mjs:18-23]           |
| Next version          | highest fork tag in `[Z*100, Z*100+99]` plus one; first is `Z*100`      | [next-version.mjs:26-36]           |
| Limit                 | 100 fork releases per upstream base; then "sync upstream first"         | [next-version.mjs:37-38]           |
| Tag                   | `v<version>`; remote hosts download from `releases/download/v<version>` | [docs/banneret/maintaining.md:117] |
| Upstream tags         | fetched into `refs/upstream-tags/`, never into the fork's tag namespace | [maintaining.md:119]               |

Versions always increase, so every updater sees each release as newer [maintaining.md:117].

### Release states

| State      | How it is reached                                                                                                                                                                  | Who sees it as an update                                                                                                                                                                                                                                                                                                                                                                                                             |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Prerelease | `banneret-release.yml` run by hand with `prerelease: true`, or any run, the daily sync's too, while the repository variable `BANNERET_PRERELEASE_FIRST` is `true` (off by default) | the desktop app on the stable track skips it (`allowPrerelease` false) [apps/desktop/src/updates/DesktopUpdates.ts]; `install.sh` uses `releases/latest`, which skips it [make-install-scripts.mjs]; `banneret update` and the update dialog skip it only where `BANNERET_SKIP_PRERELEASES` is `1` or `true` (off by default), and otherwise offer it [apps/server/src/banneret/releaseSource.ts; packages/shared/src/cliRelease.ts] |
| Latest     | release without `--prerelease`, or a prerelease promoted on GitHub by a person                                                                                                     | everyone                                                                                                                                                                                                                                                                                                                                                                                                                             |

Promotion from prerelease to Latest is a manual GitHub step; no workflow does it. Drafts are skipped by every
lookup [packages/shared/src/cliRelease.ts]. `banneret update <version>` and an exact pick in the dialog
install a prerelease with either switch on. The prerelease skip covers the stable track only. The
[native phone apps](desktop-service-cli.md#phones), which are out of scope, do not read the machine's switch.

Each release lists the patch-layer size and its change since the previous release, and states that builds are
unsigned and unofficial [banneret-release.yml:77-96, 302-310].

### Release build

1. **Resolve version:** given, or `next-version.mjs`; must match `^[0-9]+\.[0-9]+\.[0-9]+$`; an existing tag
   fails [banneret-release.yml:57-75].
2. **Patch report.** Fetch the upstream tag and report the changed lines with `hook-budget.mjs` [banneret-release.yml:77-96].
3. **Bundle:** check shipped identity, including bare `t3` launcher names, across app and package source
   (including fork-owned `banneret/` directories) and release scripts. Build with empty Clerk and relay
   keys, then scan the bundle for upstream destinations [banneret-release.yml:98-170].
4. **Platforms:** Linux x64 AppImage, Windows x64 NSIS, macOS arm64 dmg, each with a CLI archive
   [banneret-release.yml:172-243].
5. **Publish:** generate `install.sh` / `install.ps1`, rename Windows feed files to `<channel>.yml`, write
   `SHA256SUMS`, then `gh release create v<version>` with installers, feeds, archives and
   `banneret-plugin-check.mjs` [banneret-release.yml:278-319].

### Upstream sync

`banneret-sync.yml` runs daily at 06:17 UTC, or by hand with a tag [.github/workflows/banneret-sync.yml:12-20].

| Step                                                                                                            | On failure                                     |
| --------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| Pick the newest upstream `vX.Y.Z`; stop if not newer than `UPSTREAM_TAG` [sync.yml:52-74]                       |                                                |
| Merge; conflicts only in brand assets or `routeTree.gen.ts` keep the fork's side [sync.yml:124-136]             | other conflicts open a `sync/<tag>` PR         |
| Write `UPSTREAM_TAG`, install, regenerate the route tree [sync.yml:138-160]                                     | PR                                             |
| `check-identity.mjs` [sync.yml:162-166]                                                                         | PR "upstream added official T3 Code identity…" |
| `hook-budget.mjs` reports changed upstream lines [sync.yml:168]                                                 | Warning, then sync continues                   |
| Push `main`, disable any upstream workflow that is not `banneret-*` or `release-desktop.yml` [sync.yml:175-190] |                                                |
| Call `banneret-release.yml` with only `ref`; `BANNERET_PRERELEASE_FIRST` decides the state [sync.yml:192-201]   |                                                |

The sync needs a `SYNC_TOKEN` with Contents, Pull requests and Workflows write [sync.yml:9-10]. Upstream's own
workflows stay disabled [maintaining.md:136].

### Upstream patch report

Rules for fork changes [maintaining.md:7-15]:

- New behaviour goes in new files. Upstream files get only hook-in lines.
- Fork screens are English-only, with no translation keys.
- Brand assets overwrite upstream's files in place; installers are generated; the route tree is regenerated.

`hook-budget.mjs` diffs `HEAD` against the pinned upstream tag and counts files and lines changed in files that
exist upstream [scripts/banneret/hook-budget.mjs:36-77]. It leaves out brand icons, `banneret-*` workflows,
`docs/banneret/`, `scripts/banneret/`, lock files and `routeTree.gen.ts` [hook-budget.mjs:10-19].

PR CI reports the proposed merge into main. Main pushes, releases and upstream sync report their own revision.
The script exits successfully after printing the measurement or a warning when the measurement is unavailable.
For a release delta, it compares the previous release with that release's pinned upstream tag.
[hook-budget.mjs](../../../scripts/banneret/hook-budget.mjs) · [PR workflow](../../../.github/workflows/banneret-egress.yml)

### No traffic to T3's servers

Build-time rewrites change upstream source before bundling. Each rule is anchored on upstream's exact text; a
missing anchor fails the build [scripts/banneret/egress/brand.mjs:70-82].

| What                             | Change                                                               | Source                                                          |
| -------------------------------- | -------------------------------------------------------------------- | --------------------------------------------------------------- |
| Hosted app `app.t3.codes`        | the local origin, or `http://127.0.0.1:3793`                         | [egress/brand.mjs:4-7]                                          |
| Hosted pairing and approval site | `VITE_HOSTED_APP_URL` / `BANNERET_HOSTED_APP_URL`, empty in releases | [egress/brand.mjs:11-23; docs/banneret/mobile.md:7]             |
| Product analytics                | always off (`enabled` forced to `false`)                             | [egress/brand.mjs:48-50]                                        |
| Welcome page notice              | "Banneret Hub does not send product analytics."                      | [egress/brand.mjs:24-29]                                        |
| Links to t3.codes                | the fork's GitHub repo and docs                                      | [egress/brand.mjs:42-47]                                        |
| `pingdotgg/t3code`               | `CoreosG/banneret-hub` everywhere                                    | [egress/brand.mjs:81]                                           |
| Update sources                   | see "Update sources" below                                           | [egress/brand.mjs:51-67]                                        |
| T3 Connect                       | no Clerk or relay keys at build time; `connect` command unavailable  | [banneret-release.yml:104-107; apps/server/src/binCli.ts:47-70] |

Checks:

| Check                | What it proves                                                                                                                                                                | Source                                       |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| `egress/bundles.mjs` | no URL to `t3.codes`, `t3.chat`, `ping.gg`, `t3.sh`, `t3code.*`, `posthog.com` or `pingdotgg/t3code` in shipped scripts and assets, except two fixed strings                  | [egress/bundles.mjs:5-34]                    |
| `egress/runtime.mjs` | the built server plus a browser, run with no network, start, pair, and join a fake relay without one request to an upstream host, GitHub `pingdotgg/t3code`, npm `t3` or Expo | [egress/runtime.mjs:1-106; egress/probe.cjs] |

Both run on every PR to `main` [banneret-egress.yml:24-27]. `bundles.mjs` also runs in each release
[banneret-release.yml:140-141].

### Update sources

By default every update path reads the fork's releases on GitHub (`CoreosG/banneret-hub`):

| Path                          | Source of versions                                                   | Source of files                | With a managed update mirror                                       | Source                                                                            |
| ----------------------------- | -------------------------------------------------------------------- | ------------------------------ | ------------------------------------------------------------------ | --------------------------------------------------------------------------------- |
| Desktop app                   | `latest*.yml` feeds on the GitHub release                            | GitHub release assets          | feed and installers from the mirror's root                         | [scripts/banneret/desktopIdentity.ts; apps/desktop/src/updates/DesktopUpdates.ts] |
| `banneret update`             | `api.github.com/repos/CoreosG/banneret-hub/releases`, up to 10 pages | `releases/download/v<version>` | the platform's feed file; files under `v<version>/`                | [apps/server/src/cli/update.ts]                                                   |
| Update dialog, remote servers | same API, cached 1 minute, 15 s timeout                              | same                           | a track from the feed file; an exact version from its `SHA256SUMS` | [apps/server/src/banneret/releaseLookup.ts]                                       |
| `banneret service install`    | its own version                                                      | `releases/download/v<version>` | `v<version>/` on the mirror, when the runtime is not already there | [apps/server/src/banneret/releaseSource.ts; apps/server/src/cloud/bootService.ts] |
| SSH hosts the desktop sets up | the desktop's version                                                | `releases/download/v<version>` | `v<version>/` on the mirror                                        | [apps/desktop/src/main.ts; packages/ssh/src/tunnel.ts]                            |
| Installers                    | `releases/latest`                                                    | `releases/download/v<version>` | `BANNERET_RELEASE_BASE_URL`: the platform's feed file and files    | [make-install-scripts.mjs; install-mirror.sh, .ps1]                               |

**Update mirror.** A managed policy's `limits.updates.feedUrl`, an https URL, names it; without a policy there is
none. It follows GitHub's release layout: `latest*.yml` and installers at the root, `t3-*` archives and
`SHA256SUMS` under `v<version>/` [docs/user/managed-policy.md]. It has no preview builds. Rules:

- A downloaded archive is installed only when its SHA-256 matches `SHA256SUMS` from the same source; the desktop
  updater checks the SHA-512 in the feed file. A GitHub token is never sent to a mirror.
- Error text names the organization or the file, never the mirror URL, which can hold a token.
- The mirror URL may carry a query, such as a signed URL's token; a file's path goes before it
  [packages/shared/src/cliRelease.ts].
- A policy that cannot be read turns desktop updates off and fails `banneret update` and a download by
  `banneret service install`.
- An installed app ignores `BANNERET_RELEASE_BASE_URL`; only the installers read it, and they refuse a URL
  that is not https [scripts/banneret/egress/brand.mjs; make-install-scripts.mjs].
- With it set, the installers never contact GitHub. Without `BANNERET_VERSION` they read the newest version from
  the platform's feed file (`latest*.yml`, or `nightly*.yml` with `BANNERET_CHANNEL=nightly`), and stop if it
  cannot be read. They refuse the preview channel [scripts/banneret/install-mirror.sh, install-mirror.ps1].

Upstream's managed-policy refusals still work: `updates.mode: "off"` and `allowNightly: false`
[apps/server/src/policy/managedUpdates.ts:24-35].

Without a mirror the app checks GitHub, which reveals the machine's IP address to GitHub [docs/banneret/privacy.md:21-22].

### How a server applies an update

The service launcher owns the runtime; the server child asks it to update over IPC
[docs/internals/07_server-updates.md:3-15].

| State      | Event                                           | Next                                                               |
| ---------- | ----------------------------------------------- | ------------------------------------------------------------------ |
| running v1 | update requested                                | pending (recorded durably before the old child stops)              |
| pending    | not enough disk for a database snapshot         | refused                                                            |
| pending    | old child exits                                 | snapshot SQLite once, start the new version as a trial             |
| trial      | migrations done, HTTP bound, reports `prepared` | launcher commits the new version, child accepts work (`committed`) |
| trial      | fails or times out                              | stop, restore the snapshot, boot v1 (rolled back)                  |

[07_server-updates.md:17-28]. Clients match the launcher's update id with the reconnected state to tell commit from
rollback [07_server-updates.md:30-35]. Interrupted threads resume after restart unless waiting on the person,
archived, settled or snoozed; a turn that crashed 3 times in a row waits [docs/user/updating.md:20-26].

### Update dialog

The sidebar **Update** button updates providers, servers and the desktop app together
[docs/user/updating.md:5-11]. The fork adds:

- **Per-machine choice:** the button says "Update N machines"; every machine starts ticked; rows that update with
  this app cannot be unticked; the choice is in memory only [apps/web/src/banneret/updateSelection.ts:1-38].
- **Version column:** "1.2.17 → 1.2.19" for a machine that updates, "→ 1.2.19" when its current version is
  unknown, "Up to date" for one that only updates providers, nothing when the target is unknown or the versions are
  equal [updateSelection.ts:40-54; UpdateHubVersion.tsx:10-34].

### Privacy

The public notice is `docs/banneret/privacy.md`. In short [privacy.md:6-22]:

- No product analytics, including anonymous feedback; usage totals and dollar estimates stay local.
- No hosted relay or account; remote access is direct between the person's own machines.
- Data stays in `~/.banneret` on the machine that runs the server.
- A joined machine sends its relay only facts (RELAY's [relay.md](relay.md)); Solo projects send nothing.
- No human activity times or last-seen status are recorded or shown [privacy.md:29].

## Interactions

- Sync → release: `workflow_call` with `ref` only [sync.yml:192-201].
- Update dialog → own server RPC `serverGetNpmRelease` → GitHub API or the update mirror [ws.ts:2818; releaseLookup.ts].
- The Hub holds the canonical relay contract. A one-off import from a relay checkout requires its contract
  folder and full commit SHA [FAKE.md:175-187].

## Mechanism and shipped defaults

| Setting or rule               | Kind                 | Shipped value                                       | Where it is set                                 | Source                    |
| ----------------------------- | -------------------- | --------------------------------------------------- | ----------------------------------------------- | ------------------------- |
| Sync schedule                 | default              | daily 06:17 UTC                                     | `banneret-sync.yml` cron                        | [sync.yml:13-14]          |
| Product analytics             | fixed rule (privacy) | off, not switchable in releases                     | build rewrite                                   | [egress/brand.mjs:48-50]  |
| T3 Connect                    | fixed rule (privacy) | off in releases; opt-in only in a source build      | build env                                       | [mobile.md:7]             |
| Update source                 | default              | the fork's GitHub releases (`CoreosG/banneret-hub`) | managed policy `limits.updates.feedUrl`         | [managedUpdates.ts]       |
| Releases start as prereleases | default              | off                                                 | repository variable `BANNERET_PRERELEASE_FIRST` | [banneret-release.yml]    |
| Lookups skip prereleases      | default              | off                                                 | `BANNERET_SKIP_PRERELEASES` on the machine      | [releaseSource.ts]        |
| Mirror files verified         | fixed rule (safety)  | always                                              | code                                            | [pinnedRuntime.ts]        |
| Desktop update poll           | mechanism            | every 4 hours                                       | code                                            | [DesktopUpdates.ts:66]    |
| Release lookup cache          | mechanism            | 1 min, 32 entries, 15 s timeout                     | code                                            | [releaseLookup.ts:16-24]  |
| Managed update refusal        | mechanism            | none unless a managed policy sets it                | managed policy                                  | [managedUpdates.ts:24-35] |

## Known gaps

- Releases do not start as prereleases, and lookups do not skip them, until their switches are turned on:
  [PRD-MACH-prerelease-then-latest](../prd/PRD-MACH-prerelease-then-latest.md).
- `docs/user/telemetry.md`, `updating.md` and `docs/operations/03_release.md` describe upstream's telemetry,
  tracks and release process, not the fork's.

## Decisions

- [MACH-02 Identity rewrite at build time](../decisions/MACH-02-identity-rewrite-at-build-time.md)
- [MACH-03 No traffic to T3's servers; only telemetry and T3 services are removed](../decisions/MACH-03-no-t3-egress.md)
