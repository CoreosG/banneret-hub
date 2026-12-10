# PRD-TASK: Lease clocks for agents and people, and takeover

## Status

Approved PRD · 2026-12-01. Partial. The Hub implements takeovers of person claims, and of agent claims when the
relay also advertises `lease_takeover_agent`. Relay activation and the relay's heartbeat rules for agent claims
remain open.

## Current behaviour

- The relay has one clock pair: stale after `staleSeconds` (default 21,600 = 6 h), expired after `expirySeconds`
  (default 86,400 = 24 h), for everyone [relay internal/hub/contract/relay-v1/types.go:61-72],
  [relay internal/hub/config/config.go:459-462].
- Time counts in wall-clock seconds, not working days [relay internal/hub/enrolment/board.go:224-240].
- An expired lease stays held until the tracker releases it. Nobody but the holder can end it, except through the
  override release [docs/banneret/relay-v1/README.md:479-482].
- The override release is a role check: the relay counts a release by anyone holding the role template named `founder`
  [relay internal/hub/source/github/poll_work.go:368-393]; the Hub counts its own person when they hold
  `relay.admin` [apps/server/src/banneret/lease/LeaseService.ts:220-221]. The two sides disagree.
- There is no takeover notice and no objection window.
- The relay asks each Hub for a heartbeat every 30 seconds [relay internal/hub/enrolment/facts.go:13]. After a
  relay start, the heartbeat cache counts as not yet filled for three heartbeat periods (90 seconds)
  [relay internal/hub/enrolment/board.go:41-43].

## Requirements

- R1. The relay keeps two clock pairs, one for leases held by agents and one for leases held by people. Each pair
  has a stale time and an expiry time.
- R2. Clocks for people count working days. The working calendar (days of the week; time zone) is company
  configuration.
- R3. A new relay starts with these shipped defaults, each changeable by the company:
  agents: heartbeat expected every 5 min, stale after 20 min, expired after 2 h;
  people: stale after 3 working days, expired after 7 working days; takeover objection window 24 h.
- R4. Each relay sets its own lease clocks. Lease clocks are policy: the mechanism holds no value. The shipped
  default template sets the R3 values; it is enabled out of the box, so a new relay starts with them, and a
  company may change each value or switch the clocks off. With no lease clock set, a lease never goes stale or
  expires (no rule), so no takeover is offered on it. A zero or negative clock fails start-up.
- R5. Whether a lease is held by an agent or a person is read from the claim line's `<agent>` part and the
  heartbeat facts. A claim made by an agent tool, whose `<agent>` is `<provider>-<thread>` or
  `sandbox-…`, is an agent lease; a claim from the Take button is a person lease.
- R6. **Takeover.** Anyone who may take tasks may post a takeover notice on a `stale` or `expired` lease. The
  notice is a protocol line on the tracker, written on the taker's own login.
- R7. The holder may object within the objection window. A comment or a release by the holder ends the takeover
  attempt.
- R8. When the window ends with no objection, the taker holds the lease. The fold records the old holder's claim as
  ended by takeover, not as a release by the holder.
- R9. Takeover replaces the override release. No role name decides who can end another person's lease.
- R10. The fold fixtures gain cases for each takeover path, and every reader of the protocol runs them.
- R11. Each takeover notice, objection and completed takeover is a feed entry and a task-thread line.

## Acceptance criteria

1. With default clocks, an agent lease with no signal for 21 minutes shows `stale`; one with none for 2 h 1 min
   shows `expired`.
2. A person lease with no signal from Friday 18:00 shows `active` on Monday 09:00 and `stale` after three working
   days.
3. A relay config with a zero or negative clock fails to start with a plain error. With no clock set for a kind of
   lease, those leases never show `stale` or `expired`.
4. A takeover notice on an `active` lease is ignored by the fold.
5. A takeover notice on a `stale` lease, with a holder comment 2 h later, leaves the holder in place.
6. A takeover notice with no holder reply for 24 h makes the taker the holder on every board.
7. A release written by a person with any role, about someone else's lease, is ignored by the fold.
8. The Hub and the relay give the same fold result for every fixture.

## Mechanism vs default

- Mechanism: two clock pairs, working-day counting, takeover notice and objection window, the fold rules.
- The mechanism holds no value. The shipped default template sets the R3 starting values; it is enabled out of the
  box, and a company may change each value or switch the clocks off (R4).

## Out of scope

- Removing a stale holder's assignee automatically. The tracker changes only on a person's own login.
- Who may take tasks at all (tracker rights stay the gate).

## Settled points

- The takeover notice's line is `takeover: <login>/<agent>`. Any non-protocol comment by the holder is an
  objection.
- With a 5-minute agent heartbeat, the start-up grace stays three heartbeat periods.

- Agent decision, pending approval. The relay attests to the exact requester-authored comment
  after checking tracker rights and `leases.takeover`. It stores the acceptance policy and
  deadline with the comment ID. This follows R6's requirement to preserve the requester's
  tracker login and R10's requirement that every reader reach the same result.

- Agent decision, pending review: a heartbeat alone is not an objection; only a comment or a release on the
  holder's login ends a takeover, of an agent claim as of a person's.
- Agent decision, pending review: a relay offers takeover of agent claims with the board flag
  `lease_takeover_agent`. It weighs heartbeats when it accepts a notice; every reader then checks the tracker
  signals and the attestation, which all of them have.

## Open points

- The relay does not yet judge an agent claim by its heartbeats at acceptance, or advertise
  `lease_takeover_agent`. Until it does, nobody is offered takeover of an agent claim.
- The Hub ages an agent claim from tracker comments alone, so it can offer a takeover that a relay then refuses
  because the agent is still sending heartbeats. The refused notice stays on the issue and counts for nothing.

## Folds into

[map/tasks-and-leases.md](../map/tasks-and-leases.md), "The fold" and "Lease state on the board".
