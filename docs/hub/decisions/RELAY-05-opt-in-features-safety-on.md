# RELAY-05: Opt-in features ship off; default templates and safety limits ship on

## Status

Approved decision · 2026-12-01

## Context

The product serves many companies. Health checks, chat, the office features and the pool suit some companies and
not others. A company still needs working rules on day one, without writing them itself. Limits that protect the
relay and people's machines are different again: switching them off by default would expose every new relay.

## Decision

- **Mechanism.** Product code holds no policy value. A policy key that is absent from configuration means "no rule".
- **Shipped default templates.** The fork ships one default template pack: role templates, default skills and
  agent-facing texts, board and stuck rules, release reasons, Needs-you classes, review and ask rules, lease clocks,
  pool queue rules. It is enabled out of the box. A company may replace it or switch any part off. It holds no
  company-specific literal: no organisation, repository, host, person, board, domain, label, link keyword or branch
  name that one company created for its own use.
- **Never switched on by the template pack.** A person or a company turns each on:
  - Waking another person's agent: off. A new agent wakes only for its owner until its owner turns waking on.
  - Opt-in features: off on a new relay, including one started from the configuration the fork ships: chat, the
    four office features (presence, status, sharing, meeting links), health, the usage display, outside access,
    the pool. A company turns each on in its relay configuration; a person's own choices (sharing their
    machines, waking) stay that person's.
  - Memory copies and Banneret-only memory mode are a person's own opt-in: never switched on by the template
    pack; a company may forbid a memory copy in its relay configuration.
- **Safety limits** ship on with working values: request body size, rate limits, pending-join caps, event-stream
  caps, the clock window, the counter window, new-person approval, the shared-thread copy limits. A company may
  loosen them where a setting exists.
- **Company values** live only in that company's own configuration record.
- Board, task and feed sections are part of the mechanism and are served whenever the relay has a board source.

Today the Team section and its four flags are always served, and within chat the agents, DMs, search, private
channels and task links are on unless set to false. See the Known gaps on
[relay-data-and-config.md](../map/relay-data-and-config.md).

## Boundaries

- Lists no feature's behaviour; each feature's map page says what switching it on does.

## Rejected options and why

- **Everything on by default:** pushes one company's workflow on all.
- **Policy empty with no shipped templates:** every new company would have to write its rules before working.
- **Safety limits empty by default:** an empty limit admits anyone or anything.

## Sources

relay `internal/hub/config/config.go:88-196`; `internal/hub/enrolment/server.go:86-96, 289-314`; relay-v1/README.md:927-940.
