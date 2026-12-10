# PRD-PLUG: Community plugin listing

## Status

Approved PRD · 2026-12-01. Built.

Folded into: [map/plugins-and-capabilities.md](../../map/plugins-and-capabilities.md), "Community listing".

## Current behaviour

The fork has no list of third-party plugins. The plugin docs point only at the fork's own template repository
[docs/banneret/plugins.md:7]. Nothing in `docs/` or the app names a community plugin.

## Requirements

R1. **A listing file in the public fork.** One machine-readable file,
`docs/banneret/plugins/community.json`, plus a human page rendered from it. Each entry has exactly these fields:

| Field         | Rule                                                       |
| ------------- | ---------------------------------------------------------- |
| `name`        | display name, one line, at most 80 characters              |
| `description` | one line, at most 300 characters                           |
| `repository`  | HTTPS URL of the plugin's own repository                   |
| `installer`   | HTTPS URL of the plugin's manifest or install instructions |
| `publisher`   | the person or organisation that publishes it               |
| `version`     | the version the entry was last checked at                  |

An entry has a `repository`, an `installer`, or both.

R2. **References only.** The fork never hosts, vendors, mirrors, builds or runs a listed plugin's code, and adds
no download or install button that fetches it through the project's infrastructure. An entry links out.

R3. **How an entry is added.** A pull request to the public fork adds or changes one entry. The entry's
repository or installer must be reachable and lead to a `plugin.json`; the released conformance checker report for that
version is linked in the pull request.

R4. **Neutral presentation.** The page says the plugins are third-party, unreviewed for security, and run under
the publisher's own terms. No ranking or endorsement.

R5. **Removal.** An entry whose repository or installer disappears, or whose plugin declares a contract version
outside the supported range ([PRD-PLUG-plugin-contract-versioning](../PRD-PLUG-plugin-contract-versioning.md)), is
removed by a pull request; the page keeps no history.

## Acceptance criteria

1. The fork contains the listing file and page; a schema test rejects an entry with a missing field, an extra
   field, neither `repository` nor `installer`, or a non-HTTPS URL.
2. `grep` over the fork finds no source file copied from a listed plugin repository.
3. The page renders every entry with name, description, publisher, version and a link to its repository or
   installer.
4. The plugin docs page links to the listing.

## Mechanism vs default

Mechanism: the file, schema and page. No default entries are required; the fork's own template may be the first
entry.

## Out of scope

A plugin store, ratings, install-from-app, hosting or building third-party code.

## Open points

- Agent decision, pending review: the list ships empty, because the fork's template has no linked checker report yet.
- Agent decision, pending review: the page is committed Markdown that a plugin kit unit test keeps equal to the JSON, sorted by name; the app does not load the list.

## Folds into

`map/plugins-and-capabilities.md`, a new "Community listing" section.

## Sources

docs/banneret/plugins.md:7.
