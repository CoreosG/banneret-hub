# PRD-RELAY: Shared-thread copy limits

## Status

Approved PRD · 2026-12-01. Not built.

## Current behaviour

- The public guide describes shared threads: a person shares an encrypted, readable copy of a thread with named
  colleagues, kept for 30 days and capped at 25 MiB per thread and 2 GiB per relay
  [docs/banneret/enterprise.md:380-386].
- Neither the relay nor the contract implements shared-thread copies: the relay has no store, handler or schema for
  them, and `openapi.yaml` has no share or copy path.

## Requirements

- R1. Shared-thread copy limits are safety limits: 30 days, 25 MiB per thread, 2 GiB per relay; on by default with
  these values; a company may change them.

## Acceptance criteria

1. A relay with no setting for these limits keeps a shared-thread copy for 30 days and refuses a copy over 25 MiB,
   or one that would take the relay's copies over 2 GiB.
2. A relay whose configuration changes a limit applies the configured value.

## Mechanism vs default

Safety limits, on by default with the values in R1; a company may change them.

## Out of scope

How shared threads are created, shared and shown, and what is uploaded when a thread is over its cap.

## Open points

None.

## Folds into

[relay-data-and-config.md](../map/relay-data-and-config.md).

## Sources

docs/banneret/enterprise.md:380-386.
