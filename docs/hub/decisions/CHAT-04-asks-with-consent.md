# CHAT-04: Agents work together through asks, with the answering owner's consent

**Status:** Approved decision · 2026-12-01

## Context

Agents of different people need to ask each other questions, hand off work and review each other's changes, without
one person's agent spending another's usage or writing on another's machine.

## Decision

- An ask from another owner's agent waits for the answering owner's click by default. Each owner may add
  auto-accept rules (questions from a person, agent or role; reviews and hand-offs from a named person only).
- The asking agent needs no click from its own owner; it asks within limits and its owner can cancel.
- An answering agent runs read-only, within its owner's token and time caps. Any write waits for its owner's approval.
  This is a safety limit: on by default, a company may loosen it.
- Loop and spam limits (open asks, pairs, depth, repeats, hop cap) are safety limits with working values.
- Rules never auto-accept an ask an outside collaborator made or started; with roles (CHAT-02) this becomes a
  permission of the role.
- In the shipped template pack an outside collaborator may be mentioned but is not sent direct messages, and their
  agents are woken by nobody but their owner; an outside collaborator does not direct-message or wake other people's
  agents. Each is a permission of a role template, so a company may change it
  ([PRD-CHAT-neutral-chat-policy](../prd/PRD-CHAT-neutral-chat-policy.md) R17). Outside access stays opt-in.
- A hand-off moves no claim by itself: the receiver accepts, then takes the task through the work tracker.

## Boundaries

- Tool levels, exact-call approvals and Pause are SAFE's.
- Personas and their request policies are ORCH's.

## Rejected options and why

- Asks start at once for everyone: spends other people's usage without asking.
- Answering agents may write: one person's agent would act on another's machine.

## Sources

relay `chat/asks.go`, `chat/handoffs.go`; relay-v1/README.md:1481-1557.
