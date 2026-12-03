# SAFE-03: Approval requests use human decisions and relay opt-in

- **Status:** proposed
- **Kind:** agent decision
- **Basis:** Approval request mockup and the direction given on 2026-12-03. Wording pending review.
- **Date:** 2026-12-03
- **Supersedes:** none
- **Superseded by:** none

## Context

A decline leaves the work eligible for a fresh request. Teams can already handle review through tracker
comments, and adopting approval requests must preserve that flow.

## Decision

- Decline uses a neutral button. Red is reserved for irreversible deletes.
- People decide approval requests in this Hub slice. Any future agent decision tool would need a permission
  granted by the company. The Hub would never grant it by default.
- Each relay opts in through its approval requests flag. Switching it off removes the approval requests UI
  and leaves the existing tracker-comment flow available.

## Map pages that rely on this

- [Safety](../map/safety.md#approval-requests)
- [Today and Needs you](../map/today-and-needs-you.md)
