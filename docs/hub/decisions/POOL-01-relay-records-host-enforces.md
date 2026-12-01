# POOL-01: The relay records the pool; the host enforces it

**Status:** Approved decision · 2026-12-01

## Context

A company may offer a Linux server to its people. Seats and sandboxes need a common queue and a place to show limits. The relay is reachable by everyone; the host is the only place that can actually start, limit and clean up work.

## Decision

- The relay keeps seat requests, the sandbox queue, host reports and the effective policy. It never dials a host, never creates an account and never runs a container.
- The host's pool service calls the relay: it reports facts, asks for the next offer and reports booking states.
- The host checks every offer itself: the requester's signature, the host, size, image digest, slot count and size ceilings. A root-owned host file caps every limit, so a hostile relay can lower limits but never raise them.
- Each seat and sandbox is limited by the host's own Linux tools: systemd slice settings, XFS project quotas and container limits.

## Boundaries

- Does not cover host-wide protection of the operating system and its core services. That is the host administrator's choice.
- Does not cover enrolment of a seat as a machine (see [workspaces and enrolment](../map/workspaces-and-enrolment.md)).

## Rejected options and why

- The relay places or reclaims sandboxes: gives the relay a path into machines.
- Kubernetes, Coder or E2B: more infrastructure than a small company's host needs.
- An earlier rule kept all sandboxes and quotas out of the product. It was narrowed: the relay may record a line and publish limits, because that gives it no power over a machine.

## Sources

[relay-v1/README.md:1797-1865]; [scripts/banneret/pool/sandbox.py:92-121]; [scripts/banneret/pool/provision.py:57-75]
