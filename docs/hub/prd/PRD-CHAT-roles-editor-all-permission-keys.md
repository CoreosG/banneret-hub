# PRD-CHAT: The roles editor shows every permission the relay knows

## Status

Approved PRD · 2026-12-01. Partly built.

## Current behaviour

- Partly built: the editor and role calls ship; the catalog, `agents.ask` control and workspace hint do not.
- The editor's checkbox list is a copy in Banneret Hub. It has no entry for `agents.ask`, which the relay requires for
  asks, hand-offs and their tools. A company admin cannot turn asks on for a role from Banneret Hub.
  [apps/web/src/banneret/chat/Roles.tsx:15-41] [relay chat/asks.go:750] [relay enrolment/machines.go:279-292]
- Checked by comparing the editor's groups with the contract's `RolePermissions`: `agents.ask` is the only boolean
  key missing. [relay-v1/openapi.yaml:3583-3637]
- The four keys an outside role cannot hold are also a copy in Banneret Hub. [apps/web/src/banneret/chat/Roles.tsx:42-47]
- A key the editor does not show is kept on save, so nothing is lost, but it cannot be seen or changed.
  [apps/web/src/banneret/chat/Roles.tsx:237]
- In a personal workspace with a company joined, the Roles screen renders nothing, and the settings search for
  "Workspace roles" lands on an empty Accounts page. [apps/web/src/banneret/chat/Roles.tsx:75-81]
  [apps/web/src/banneret/settingsSearch.ts:29]

## Requirements

1. **R1 Catalog from the relay.** `GET /roles` also returns the permission catalog: for each key its id, value type
   (flag, one of a list, or board list), allowed values, a plain label, a group, and whether a role for outside
   collaborators may hold it.
2. **R2 Editor reads the catalog.** The editor shows one control per catalog key, grouped as the catalog says. It
   holds no list of its own.
3. **R3 Asks.** `agents.ask` appears in the Agents group as **Ask other agents**.
4. **R4 Outside roles.** Ticking **For outside collaborators** disables exactly the keys the catalog marks as not
   allowed for such roles.
5. R5. (Removed: the relay refuses a role with a key its catalog does not list, because `RolePermissions` allows no
   other properties [relay enrolment/roles.go:68] [relay-v1/openapi.yaml:3583-3585]; with R2 the editor shows the
   relay's own catalog, so no unknown key can reach it.)
6. **R6 Workspace hint.** When the active workspace is personal and the person holds `relay.admin` in a joined
   company workspace, the Roles section says **Switch to <workspace name> to manage roles**, with a button that
   switches workspace.

## Acceptance criteria

1. A relay that adds a new permission key shows it in the editor without a Banneret Hub release.
2. An admin ticks **Ask other agents** on a role and saves; a holder's agent is then offered `banneret_agent_ask`.
3. On an outside role, the four admin keys are disabled and the rest stay editable.
4. (Removed with R5.)
5. In Personal, an admin of a joined company sees the switch hint, and the button opens the company's Roles screen.

## Mechanism vs default

All mechanism. The catalog's labels and groups are product text. The editor checks and shows permissions, never a
role's name. The four role templates are part of the shipped default template pack: created on a new relay by
default; a company may edit, remove or replace them (see
[PRD-CHAT-neutral-chat-policy](PRD-CHAT-neutral-chat-policy.md) R9–R10).

## Out of scope

- New permission keys themselves (see [PRD-CHAT-neutral-chat-policy](PRD-CHAT-neutral-chat-policy.md)).
- Which roles the template pack holds, and the new-member role (PRD-CHAT-neutral-chat-policy R9–R10).

## Open points

None.

## Folds into

[map/roles-and-permissions.md](../map/roles-and-permissions.md), "The Roles screen" and "Interactions".

## Sources

fork `apps/web/src/banneret/chat/Roles.tsx`, `settingsSearch.ts`; contract `RolePermissions` [relay-v1/openapi.yaml:3583-3637].
