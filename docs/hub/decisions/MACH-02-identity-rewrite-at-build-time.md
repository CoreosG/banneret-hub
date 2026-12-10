# MACH-02: Keep upstream source unedited; rename identity at build time

## Status

Approved decision · 2026-12-01

The [upstream patch report](../map/updates-and-releases.md#upstream-patch-report) replaces the
line-count enforcement described in this decision. The identity rules still apply.

Kept as a record because it is hard to reverse: the home folder, app id, link scheme and service names
are written into every installed machine's data paths and OS registrations; changing them later strands that
state.

## Context

The fork merges upstream T3 Code daily. Every edited line in an upstream file can conflict on the next merge. The
fork must also never share state, links or a service with an official T3 Code install on the same computer.

## Decision

- Fork behaviour lives in new files. Upstream files get only hook-in lines, counted by the hook budget (900-line
  ceiling).
- Identity changes at build time: product name, `T3CODE_*` variables, the `t3code://` scheme, the `t3` command name
  and process title. Source and tests keep upstream's text.
- Home `~/.banneret`, app id `com.coreosg.banneret-hub`, port 3793 and service names differ from T3's, so both apps
  can run side by side.
- Discovery paths `/.well-known/t3/*` stay upstream's, because the stock phone app, peers and tunnels read them, and
  the environment id in the answer prevents confusion.
- Identity checks fail the build when official identity appears beyond a reviewed baseline.

## Boundaries

- Does not decide what network destinations are removed (MACH-03).
- User docs under `docs/user/` are not rewritten; that is a known gap.

## Rejected options and why

- Edit upstream files directly: every edit is a future merge conflict.
- Rename the discovery paths: breaks the stock phone app and peers, and gains nothing.

## Sources

docs/banneret/maintaining.md:3-104; scripts/banneret/brand.mjs; scripts/banneret/check-identity.mjs;
scripts/banneret/hook-budget.mjs.
