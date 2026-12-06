# POOL-03: Outside sandboxes use a private connection to the pool host

- **Status:** proposed
- **Kind:** agent decision
- **Basis:** The requested private TLS route is written here for approval of its exact wording.
- **Date:** 2026-12-06
- **Supersedes:** none
- **Superseded by:** none

## Context

A booking without a seat cannot rely on its owner having a host login. The sandbox
keeps its existing loopback listener. A company can make its pool host reachable on
its private network.

## Decision

A pool host may expose one TLS endpoint on its private network for outside bookings.
The enrolled requesting machine proves possession of the key from the signed booking
with a fresh challenge bound to the booking, the requester and the target. The target
binding covers the host's TLS identity and the sandbox for the current offer.
The machine reaches the host directly. Tool traffic stays off the relay.

## Boundaries

Outside chat and tool execution require a working end-to-end route. The host
continues to enforce booking lifetime, ownership and isolation.

## Rejected options

Requiring a seat login for forwarding would exclude bookings without seats. An encrypted
relay tunnel may be considered later for networks without a direct route.

## Map pages that rely on this

- [Pool and shared machines](../map/pool-and-shared-machines.md)
