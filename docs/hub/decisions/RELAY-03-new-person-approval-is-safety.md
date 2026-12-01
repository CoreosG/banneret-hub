# RELAY-03: Approving new people is a safety limit; the approval wait is a shipped default

## Status

Approved decision · 2026-12-01

## Context

A relay admits people to real machines' company data and to agents that act on other people's work. The relay
lets anyone in its identity source (by default, the GitHub organisation) start a join. The product rule is
"mechanisms, not policy": companies define policy, and the product ships safety limits on.

## Decision

- **Safety, on by default:** a person who is not yet admitted to the relay waits until someone holding the approval
  permission approves them. A company may set "no approval".
- **Policy:** how long a join may wait for approval. The mechanism holds no value. The shipped default template
  sets 7 days (the value the code uses today); it is enabled out of the box and a company may replace it or switch
  it off. With no wait set, a waiting join does not expire.
- Who may approve is a named permission, never a role name.
- The confirm page's machine details and "I recognise this machine" tick stay required on every relay; they guard
  against a phished code.

## Boundaries

- Does not cover outside collaborators' admission checks (two-factor, network identity, recheck timers); those
  become admission settings with today's values, see [PRD-RELAY-admission-settings](../prd/PRD-RELAY-admission-settings.md).
- Does not cover roles a new person gets; see [roles-and-permissions.md](../map/roles-and-permissions.md).

## Rejected options and why

- **Approval empty by default:** a new relay would admit anyone in the identity source to machines and agents.
- **A fixed 7-day wait in code:** a timer is a company's choice.

## Sources

relay `internal/hub/store/relay.go:29-31, 351-357`; `enrolment/browser.go:82, 232-240`.
