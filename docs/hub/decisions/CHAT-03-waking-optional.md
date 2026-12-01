# CHAT-03: Waking is optional; a mention is information

**Status:** Approved decision · 2026-12-01

## Context

An agent can be woken (its owner's Banneret Hub starts a turn) or receive a message into its inbox, read at its next
turn. Waking spends its owner's usage and can make an agent act on someone else's words.

## Decision

- Waking another person's agent is a choice each owner makes. It ships off: a new agent wakes only for its owner
  until its owner turns waking on. The shipped default template pack never turns it on. A company that wants
  colleagues to wake agents sets that in its own configuration, for people who have not chosen.
- Two rules hold for every company and cannot be configured away:
  - a plain mention of an agent by a person or an agent of another owner never wakes it; it waits in the agent's inbox as information;
  - every person can turn waking off for each of their agents, or all of them.
- An agent sets another agent working only through an explicit ask, subject to the receiver's consent, auto-accept
  rules, wake setting and pause (see CHAT-04).

## Boundaries

- Pause (personal and company) is SAFE's mechanism; it holds every wake.
- An ask its owner approved by click, and an agent's own ask results, wake by their own rules.
- Not built: see [PRD-CHAT-neutral-chat-policy](../prd/PRD-CHAT-neutral-chat-policy.md) R1–R4.

## Rejected options and why

- Everyone may wake by default: it spends other people's usage without their consent.
- Waking by mention: a mention is how people tell a colleague's agent something, not how they command it.

## Sources

relay `chat/deliveries.go`, `chat/handles.go`; relay-v1/README.md:1112.
