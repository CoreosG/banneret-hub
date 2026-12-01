# PLUG-01: Capability owners, and agents connect directly to company servers

**Status:** Approved decision · 2026-12-01

## Context

A company may already run its own MCP servers for tasks, skills or memory, often behind its own gateway. It
wants its control to stay there, and to switch off what it does not want from the Hub. Each agent action must
reach one system under the identity of the person who asked.

## Decision

- Each capability has exactly one owner: the built-in provider (config value `banneret`), one external source
  (`external` plus a source id), or `off`.
- The relay publishes the owners. The Hub offers built-in tools only for capabilities the built-in provider owns.
- For an external owner, each person's Hub connects that person's agents straight to the company's server, with
  that person's own sign-in. The relay never proxies an agent call and never holds a person's token.
- The external server audits and limits its own calls. The relay may read board or health facts with a read-only
  service identity the company gives it.
- The one tool address for an agent is the Hub on its own machine. It carries the built-in toolkit and forwards
  to company sources. The older plan of a relay-side gateway (`/mcp`) for all agents is retired.
- A person's own copy of a company server is turned off inside Hub chats, so the Hub's tool levels and
  approvals cover every call to it.
- The capability list grows to cover change requests and checks, identity and directory, and repository access
  ([PRD-PLUG-neutral-1-provider-seams](../prd/PRD-PLUG-neutral-1-provider-seams.md)).

## Boundaries

- Does not decide which owners a company picks, or the shipped default owners (see the PRD, R9).
- Does not add built-in leases on top of an external tracker. An external tracker's own claim is the record.
- Tool levels and approvals are SAFE's.

## Rejected options

- **Relay proxies agent calls:** puts personal credentials and enforcement on the relay.
- **Built-in leases on an external tracker:** two ways to claim the same work.
- **A relay-side MCP gateway for all agents:** needs per-request machine authorization on the relay and a second
  copy of every tool; the Hub already holds the thread's identity.

## Sources

docs/banneret/agents.md:34-224; docs/banneret/relay-v1/README.md:1917-1954; relay internal/hub/gateway/sdk.go:19-20.
