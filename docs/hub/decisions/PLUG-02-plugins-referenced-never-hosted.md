# PLUG-02: Plugins are separate servers, referenced and never hosted

**Status:** Approved decision · 2026-12-01

## Context

Companies must be able to replace any default without forking the Hub. Plugin code from strangers must never
run inside the app or the relay, and the project must not carry or answer for it.

## Decision

- A plugin is a separate MCP server plus a JSON manifest, in any language. The Hub never loads plugin code.
- The app is extended only through the relay's capabilities document, data-only cards inside fixed sections,
  agent tools over MCP, and links out. There are no UI code plugins.
- Plugin authoring is made easy: a public template repository, one docs page, a kit with schemas and a fake Hub,
  and a released conformance checker.
- Community plugins may be listed in the public fork as references only: name, description, repository or
  installer link, publisher and version. The fork never hosts, vendors or builds their code
  ([PRD-PLUG-community-plugin-listing](../prd/PRD-PLUG-community-plugin-listing.md)).
- The contract is tolerant by shape. The external plugin contract carries a declared version and a deprecation
  policy; it is the only versioned contract
  ([PRD-PLUG-plugin-contract-versioning](../prd/PRD-PLUG-plugin-contract-versioning.md)). Before public launch no
  notice window applies (RELAY-02).
- A separate task database is not part of the core; a third party may ship one as a plugin.

## Boundaries

Does not cover agent providers (PLUG-03) or relay adapters (PLUG-04).

## Rejected options

- **Runtime loader** (Go plugins, WASM, npm adapters, iframes): runs third-party code inside our process.
- **Hosting or mirroring community plugins:** makes the project responsible for their code.
- **Version negotiation:** ruled out by an earlier design; a declared version with a notice window is enough.

## Sources

docs/banneret/plugins.md; docs/banneret/enterprise.md:411-417; packages/banneret-plugin-kit.
