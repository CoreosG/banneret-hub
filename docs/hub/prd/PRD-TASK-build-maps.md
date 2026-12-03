# PRD-TASK: Several build maps from plan files

## Status

Approved PRD · 2026-12-01. The Hub and fake relay changes are in review. Deployment depends on a relay that publishes the multi-map snapshot.

Design approval · 2026-12-03. The build plan picker uses the Hub’s searchable keyboard menu and marks each plan as OK, broken or partial with an accessible label.

## Behaviour before this PR

- The relay reads **one** stage plan, from `stagePlan {source, repo?, path}` in its config. `knowledge` requires
  `repo` to be one of the relay's own `repos` [relay internal/hub/config/config.go:323-329, 490-515].
- The snapshot carries one `map` file, and the Map page shows one map [docs/banneret/relay-v1/README.md:649-663].
- A plan item's `restsOn` names items in the same plan only [docs/banneret/relay-v1/README.md:740-743].
- With no plan configured the map section is omitted, and the Hub says "<company> does not offer a build map."
  with no way forward [apps/web/src/banneret/MapPage.tsx:351-357].
- Map task refs resolve only for `github` issues in the relay's own organisation and repositories
  [relay internal/hub/relayviews/stageplan.go:40-56].

## Requirements

- R1. A relay may configure several plans. Each plan has an id, a title and a location: a file path in any
  repository the relay can read, or a local file. Each plan is one build map.
- R2. The snapshot carries one map file per plan plus an index of maps, in configured order, as boards do. The
  Map page has a map selector when there is more than one, and remembers the last map per workspace.
- R3. **Cross-plan links.** A plan item's `restsOn` may name an item in another configured plan as
  `<planId>:<itemId>`. Blocked propagation follows those links. A link to an unknown plan or item fails that plan
  as `malformed`, naming the rule.
- R4. Validation rejects cycles across plans as well as inside one.
- R5. **Plans and boards are linked only.** A plan names tracker tasks; a board shows tasks. Neither contains the
  other. A task's own status (before the blocked row) is the same on every board and map that shows it; `blocked`
  is computed per graph, so a board and a map may differ on it.
- R6. (Removed: already ships; see [map/boards-and-maps.md](../map/boards-and-maps.md), "Map state".)
- R7. **Setup help.** When the relay publishes an empty `maps` index, the Map page shows what a plan
  file is, links to the public schema and example, and lists the configuration keys a relay operator sets.
  When the relay omits the map section, the page shows "<company> does not offer a build map."
- R8. A plan's file format stays the public stage-plan schema, extended only by the cross-plan id form in R3.

## Acceptance criteria

1. A relay with two plans from two repositories publishes two map files, and the Map page offers both.
2. An item in plan B that rests on `A:sign-in`, whose task needs you, shows `blocked` naming that item.
3. Plan B naming `A:missing` shows plan B as not measured, `malformed`, with a detail naming the bad link; plan A
   still shows.
4. A cycle that runs through two plans fails both with `malformed`.
5. An empty `maps` index shows the setup guide with a link to the schema. When the relay omits the map
   section, the Map page shows "<company> does not offer a build map."
6. One task in two plans and on one board shows the same own status in all three; `blocked` follows each graph's
   rests-on links.

## Mechanism vs default

- Mechanism: a plan list, per-plan map files, cross-plan ids, the setup guide.
- Default: no plans configured (no map).

## Out of scope

- An "Unplanned" lane for board tasks that are in no plan.
- Plan-file pull requests proposed by an orchestrator.
- Generating plan files from prose.

## Open points

- Whether the "Unplanned" lane and plan-file proposals become requirements (for an approver to decide).
- Whether a plan may name tasks in repositories outside the relay's configured repositories.

## Folds into

[map/boards-and-maps.md](../map/boards-and-maps.md), "Maps".
