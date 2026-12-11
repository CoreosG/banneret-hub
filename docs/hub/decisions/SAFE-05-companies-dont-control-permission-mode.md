# SAFE-05: Companies don't control the permission mode

## Status

Approved decision · 2026-12-11

Supersedes in part [SAFE-01](SAFE-01-no-hub-side-permission-gate.md): its company cap on the permission mode.

## Context

The Hub had begun to let a company limit permission modes. A relay could mark a company server so that the
company's threads ran in Auto-accept edits at most, and the signed machine policy was planned to set a maximum
mode. A limit like this makes people look for ways around it.

## Decision

Owner decision 2026-12-11: a company never limits a person's permission mode; mode choice stays the person's, as in
stock T3. Safeguards (per-tool approval cards) are unaffected.

This holds in company workspaces too, threads that can reach company servers included. Neither the relay nor the
signed machine policy carries a setting that caps, blocks or hides a permission mode.

## Boundaries

- T3 Code's own mode rules are unchanged: a machine's managed policy (`limits.maxRuntimeMode`), the limit a
  delegated agent takes from its parent thread, and the ceilings of client and link grants.
- Safeguards, Hub tool levels and exact-call approvals still govern calls through the Hub. They do not reach the
  shell.

## Rejected options and why

- **A supervised shell for a company server that trusts the machine's network:** people work around it, and it
  covered only that company's threads while every other thread on the machine was on the same network. A server
  that asks each person to sign in refuses a bare call from any thread.
- **A maximum permission mode in the signed machine policy:** a company limit on the mode under another name.

## Sources

docs/user/permission-modes.md; docs/user/managed-policy.md.
