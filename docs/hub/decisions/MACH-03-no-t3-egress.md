# MACH-03: Banneret Hub sends nothing to T3's servers; other upstream features stay

## Status

Approved decision · 2026-12-01

## Context

Upstream T3 Code sends product analytics to T3's ingest service and offers T3 Connect, T3's hosted connection
service. Banneret Hub is a separate product; its users have no relationship with T3 Tools.

## Decision

- **Removed:** product analytics and every other call to a T3-operated host (`t3.codes`, `t3.chat`, `ping.gg`,
  `t3.sh`, `t3code.*`, PostHog). Releases build without T3 Connect keys. CI fails a build that names or calls such a
  destination.
- **Kept:** every upstream feature that does not need T3's servers: LAN and Tailscale access, SSH, linked
  environments, managed policy (except its update mirror, see Rejected options), local usage totals.
- **Remote access** in releases is direct (LAN or Tailscale). T3 Connect stays available only to someone who builds
  the app with their own keys.
- **Update sources** are not telemetry. Today they are the fork's GitHub releases only; a company mirror is specified,
  not built (PRD-MACH-update-mirror).

## Boundaries

- Open point: whether a release build may offer T3 Connect as an opt-in switch (off by default). Shipping it on is
  rejected below.
- GitHub is contacted for updates; that reveals the IP address to GitHub and is stated in the privacy notice.
- Provider CLIs (Claude, Codex …) talk to their providers under their own terms.

## Rejected options and why

- Remove alternate update mirrors as part of egress: a mirror is not a T3 destination. The current build
  removes them (a Known gap); PRD-MACH-update-mirror restores them.
- Ship T3 Connect on: it sends account and tunnel data to T3's service.

## Sources

scripts/banneret/egress/*; .github/workflows/banneret-egress.yml; banneret-release.yml:104-107;
docs/banneret/privacy.md; docs/banneret/mobile.md.
