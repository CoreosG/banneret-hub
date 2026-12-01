# TASK-05: Takeover replaces the override release; separate lease clocks

## Status

Pending approval.

## Context

A lease held by a stopped agent or an absent person blocks work. The shipped fix is a release written by a holder
of a special role, which ties a power to a role name. Agents and people also work at very different speeds.

## Decision

- Each relay sets its own lease clocks, separate for agents and people (people's clocks count working days).
  The mechanism holds no value. The shipped default template sets them and is enabled out of the box, so a new
  relay starts with an agent heartbeat every 5 minutes, a stale agent lease after 20 minutes and expiry after
  2 hours, a stale person lease after 3 working days and expiry after 7 working days, and a 24-hour starting
  window to object to a takeover. The company can change these values. With no lease clock set, a lease never
  goes stale or expires (no rule); a zero or negative clock fails start-up.
- On a stale or expired lease, anyone who may take tasks may post a takeover notice. The holder may object within
  the objection window; a comment or a release by the holder ends the attempt. After the window, the taker holds the lease.
  (These takeover steps are an agent decision, pending approval.)
- No role name lets someone end another person's lease.

## Boundaries

- The relay never unassigns anyone; tracker writes stay on the person's own login.
- Not built: see [PRD-TASK-lease-clocks-and-takeover](../prd/PRD-TASK-lease-clocks-and-takeover.md).

## Rejected options and why

- An override release by holders of one named role: a built-in power tied to a role name; replaced.
- One clock pair for everyone (6 h / 24 h): too slow for agents, too fast for people.
- Quiet sessions never permit takeover (an earlier rule): would let dead work block forever.

## Sources

[prd/PRD-TASK-lease-clocks-and-takeover.md](../prd/PRD-TASK-lease-clocks-and-takeover.md).
