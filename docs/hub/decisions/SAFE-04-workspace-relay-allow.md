# SAFE-04: A person may skip exact-call approvals per thread; a company can lock it

- **Status:** approved decision · 2026-12-04
- **Kind:** approver decision, made on the composer "Workspace & relay" mockup (UI-03 review). Wording to be
  confirmed on the pull request that records it.
- **Date:** 2026-12-04
- **Supersedes:** none
- **Superseded by:** none

## Context

Every built-in Hub write waits for an exact-call approval, and [SAFE-02](SAFE-02-safety-limits-vs-policy.md)
lists that hold as a safety limit only a company may loosen. A person who gives an agent Full access to code
still got a card for each workspace move and relay write.

## Decision

- A composer control, **Workspace & relay**, sets each thread to **Ask first** (the default) or **Allow**.
  Settings can hold a default for new threads. Delegated and linked threads never inherit Allow.
- **Allow** skips the card for writes that are not sensitive: workspace moves and relay writes.
- These always ask: sensitive tools, review threads, and turns started by another person or by an agent
  acting for another person. Allow applies to every other turn of the thread, including turns started by
  messages from the same person's agent threads.
- **Always allow** stays, for passing one tool while the thread is on Ask first.
- The approval card offers **Approve once** and a neutral **Deny** with an optional reason.
- A company can lock Allow off in its relay settings. An unknown policy means Ask first. In Personal the
  person decides.

This is a person-level loosening of the exact-call approval rule, within what the company allows.

## Map pages that rely on this

- [Safety](../map/safety.md#workspace--relay)
