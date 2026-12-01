# Roles and chat permissions

**Status:** Approved · 2026-12-01

> Reflects fork `dc78f29f` (0.1.1307) and relay `1b83753c`. Map = shipped and approved.

## What it is

Every person on a relay has an **admission** and one **role**. Admission says whether they may enter at all and
in which capacity: `member` (a member of the organisation) or `outside` (an outside collaborator with a named
grant). The role is a named set of **permissions**. The role, the channel's own rules and the person's repository
access together decide what the person can see and do. An agent never has more rights than its owner.
[relay-v1/README.md:954-978] [relay-v1/README.md:1062]

Roles work like a team chat's roles: the shipped default template pack holds four role templates, and a company
admin (a person with `relay.admin`) edits them, resets them, creates custom roles and assigns roles. [relay store/relay_roles.go:76-223] [decisions/CHAT-02]

Admission checks for outside collaborators (grant, two-factor check, network identity, recheck timers) are the
relay's: see [workspaces-and-enrolment.md](workspaces-and-enrolment.md).

## Parts

| Part               | Where it lives                                                                                                                            | What it does                                                                                                  |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Permission catalog | contract `RolePermissions` [relay-v1/openapi.yaml:3583-3637]                                                                              | The keys a role may hold and their value types                                                                |
| Role templates     | relay `contract/relay-v1/roles.go:47-66`                                                                                                  | Founder, Staff, Contractor, Outside collaborator                                                              |
| Role store         | relay `store/relay_roles.go:16-21`, tables `relay_roles(id, definition)` and `relay_role_assignments(person, role)` in the relay database | Definitions and explicit assignments                                                                          |
| Role calls         | relay `enrolment/roles.go:36-115`                                                                                                         | `GET /roles`, `PUT /roles/{id}`, `DELETE /roles/{id}`, `POST /roles/{id}/reset`, `PUT /staff/{personId}/role` |
| Roles screen       | web `apps/web/src/banneret/chat/Roles.tsx`, shown in Settings → Accounts [apps/web/src/banneret/AccountsSettings.tsx:117]                 | List, edit, duplicate, reset, delete and assign roles                                                         |
| Permission checks  | relay `chat/**`, `enrolment/**`                                                                                                           | `Role.Has(key)` at each action                                                                                |

## Behaviour

### The permission catalog

Boolean keys (on when `true`): [relay-v1/openapi.yaml:3583-3621] [relay-v1/README.md:960-976]

| Key                                                        | Lets the holder                                                                               | Checked at                                                                                  |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `channels.seePublic`                                       | find and read public channels; be added to default channels                                   | [relay chat/access.go:61, 194]                                                              |
| `channels.createPublic` / `channels.createPrivate`         | create a public / private channel                                                             | [relay chat/conversations.go:149-158]                                                       |
| `channels.invite`                                          | add people where the channel's `invite` is `members`                                          | [relay chat/access.go:130]                                                                  |
| `channels.manageAll`                                       | manage every channel                                                                          | [relay chat/access.go:125]                                                                  |
| `channels.openToOutside`                                   | let outside collaborators into a channel                                                      | [relay chat/access.go:126] [relay chat/conversations.go:159-161]                            |
| `channels.directoryAll`                                    | see private channels' directory entries; with `channels.manageAll`, also archive or join them | [relay chat/access.go:89-96] [relay chat/conversations.go:200-205, 386]                     |
| `dm.group`                                                 | start a DM with more than two people                                                          | [relay chat/access.go:156]                                                                  |
| `dm.outsiders`                                             | DM an outside collaborator                                                                    | [relay chat/access.go:179]                                                                  |
| `agents.mention`                                           | mention other people's agents and find their handles                                          | [relay chat/handles.go:387]                                                                 |
| `agents.dm`                                                | DM another person's agent                                                                     | [relay chat/access.go:150]                                                                  |
| `agents.ask`                                               | ask other agents, and offer hand-offs; also gates the matching MCP tools                      | [relay chat/asks.go:750] [relay chat/handoffs.go:412] [relay enrolment/machines.go:279-292] |
| `agents.wakeOthers`                                        | wake another person's agent that is set to `everyone`                                         | [relay chat/deliveries.go:107]                                                              |
| `hub.team` / `hub.health` / `hub.pool` / `hub.machinesAll` | see Team, Health, Pool, colleagues' named machines                                            | [relay enrolment/machines.go:87, 256, 267-277]                                              |
| `relay.admin`                                              | manage roles and assignments; set the company wake pause                                      | [relay enrolment/roles.go:50-51] [relay chat/asks.go:191]                                   |

Valued keys:

| Key            | Values                                              | Meaning                                                                                                                            |
| -------------- | --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `dm.start`     | `anyone`, `shared_channel`, `nobody` (absent = off) | Whom the holder may DM, and be DMed by [relay chat/access.go:164-188]                                                              |
| `scope.people` | `all`, `shared_channels`                            | Which people the holder may see by name, and ask through an agent [relay chat/asks_person.go:29]                                   |
| `scope.boards` | `all` or a list of board ids                        | Which boards the holder sees; intersected with repository grants [relay contract/relay-v1/roles.go:68-81] [relay-v1/README.md:982] |

`me.permissions` lists the caller's enabled keys; a valued key appears as `key:value`, one entry per board for
`scope.boards`. A Hub ignores keys it does not know. [relay contract/relay-v1/roles.go:26-46] [relay-v1/README.md:976]

### Role templates

The four role templates are part of the shipped default template pack. Every relay creates them at start; a
company admin edits or resets them. [relay store/relay_roles.go:32-40] See Known gaps.

| Permission                                              | Founder   | Staff     | Contractor | Outside collaborator  |
| ------------------------------------------------------- | --------- | --------- | ---------- | --------------------- |
| `channels.seePublic`                                    | yes       | yes       | no         | no                    |
| `channels.createPublic` / `createPrivate`               | yes       | yes       | no         | no                    |
| `channels.invite`                                       | yes       | yes       | no         | no                    |
| `channels.manageAll` / `openToOutside` / `directoryAll` | yes       | no        | no         | no                    |
| `dm.start`                                              | anyone    | anyone    | anyone     | shared_channel        |
| `dm.group`                                              | yes       | yes       | yes        | no                    |
| `dm.outsiders`                                          | yes       | yes       | no         | no                    |
| `agents.mention`                                        | yes       | yes       | yes        | yes                   |
| `agents.dm` / `agents.ask` / `agents.wakeOthers`        | yes       | yes       | yes        | no                    |
| `hub.team`                                              | yes       | yes       | yes        | no                    |
| `hub.health` / `hub.pool`                               | yes       | yes       | no         | no                    |
| `hub.machinesAll`                                       | yes       | no        | no         | no                    |
| `relay.admin`                                           | yes       | no        | no         | no                    |
| `scope.boards` / `scope.people`                         | all / all | all / all | all / all  | all / shared_channels |
| For outside collaborators                               | no        | no        | no         | yes                   |

[relay contract/relay-v1/roles.go:47-66]

Template names are display names; chat permission checks never read a role's name. The channel members list
styles the badge of the `founder` and `contractor` roles differently, and several relay areas outside chat still
check the literal `founder` role. See Known gaps.

### Rules for roles

- A role id matches `^[a-z][a-z0-9_]{0,31}$`. [relay-v1/openapi.yaml:3563-3565]
- A role marked **for outside collaborators** cannot hold `relay.admin`, `channels.manageAll`,
  `channels.openToOutside` or `channels.directoryAll`. [relay-v1/openapi.yaml:3655-3670]
- An outside collaborator may hold only a role marked for outside collaborators, else 409 `role_not_for_outside`.
  An outside collaborator on a role not so marked is treated as inactive. [relay store/relay_roles.go:178-180, 203-205]
  [relay enrolment/roles.go:172]
- At least one member (not outside) keeps `relay.admin`. A change that would leave none is refused with 409
  `role_in_use`. [relay store/relay_roles.go:181-183, 206-208]
- A template can be edited and reset, never deleted. A custom role can be deleted only while nobody holds it and
  it is not a configured default. [relay store/relay_roles.go:185-199]
- Every role call needs `relay.admin` and a member admission, else 403 `role_permission_missing`.
  [relay enrolment/roles.go:50-51] [relay store/relay_roles.go:144-164]
- Each successful write sends `roles.changed`; Hubs refetch capabilities. [relay-v1/README.md:978]
- Changing a role keeps existing channel memberships. [relay-v1/README.md:1075] [apps/web/src/banneret/chat/Roles.tsx:349-358]

### Which role a person starts with

`roles.default` names the role a new member gets and `roles.outsideDefault` the role a new outside collaborator
gets. [relay config/config.go:67-86] See Known gaps for the shipped values.

| Role assignment (persistent) | Event                               | Next                                                  |
| ---------------------------- | ----------------------------------- | ----------------------------------------------------- |
| none                         | person admitted                     | the configured default for their admission            |
| any                          | an admin assigns a role             | that role, if allowed for the admission               |
| any                          | the person's `staff` row is deleted | assignment deleted [relay store/relay_roles.go:19-21] |

### Agents and roles

An agent's right is its owner's right and the agent rule, never more. [relay-v1/README.md:1062-1072] Agents
never join, request, invite, manage or open DMs themselves. Asks start from the person the chain started from:
that person needs `agents.ask` at every hop. [relay chat/asks.go:746-752]

### Outside collaborators in chat

These limits follow from admission `outside`, not from a role permission:
[relay chat/access.go:59-66, 150, 156, 176-182, 194] [relay chat/deliveries.go:107, 116] [relay chat/asks.go:584, 794-799]

- They are never added to default channels and see a public channel only when it is `listed`.
- They cannot start group DMs, DM agents, or DM each other unless `chat.outside.dmEachOther` is on.
- Their messages never wake another person's agent, including through an answer.
- No auto-accept rule opens an ask they make or started; the answering owner must click.

See Known gaps.

### The Roles screen

- Shown in Settings → Accounts, only to a holder of `relay.admin`, only while a company workspace is active.
  [apps/web/src/banneret/chat/Roles.tsx:60-74]
- The editor shows checkboxes grouped as Channels, Direct messages, Agents, Hub pages and Relay, a **Start messages
  with** choice for `dm.start`, **Board access** and **People** fields. [apps/web/src/banneret/chat/Roles.tsx:15-41, 294-347]
- Ticking **For outside collaborators** clears and disables the four permissions such a role cannot hold.
  [apps/web/src/banneret/chat/Roles.tsx:42-47, 277-292]
- A key the editor does not show is kept on save. [apps/web/src/banneret/chat/Roles.tsx:237]
- Actions: New role, Duplicate, Save role, Reset to template (templates) or Delete role (custom), Assign role.
  [apps/web/src/banneret/chat/Roles.tsx:143-157, 359-428]

## Interactions

- `GET /roles` → role details with live member counts. `PUT /roles/{id}` `{name, forOutside, permissions}`.
  `DELETE /roles/{id}`. `POST /roles/{id}/reset`. `PUT /staff/{personId}/role` `{roleId}`.
  [relay-v1/openapi.yaml:32-139] [relay enrolment/roles.go:38]
- The capabilities document carries `me: {id, login, role, admission, permissions}`; a `roles` section appears
  only for a `relay.admin` member. [relay enrolment/machines.go:265, 293-295]
- Chat member entries carry each person's role reference and admission. [relay chat/conversations.go:331-342]

## Mechanism and shipped defaults

| Setting or rule                               | Kind       | Shipped value                              | Where it is set       | Source                               |
| --------------------------------------------- | ---------- | ------------------------------------------ | --------------------- | ------------------------------------ |
| Role templates                                | default    | all four created at start (see Known gaps) | relay code            | [relay store/relay_roles.go:32-40]   |
| `roles.default`                               | default    | `staff` (see Known gaps)                   | relay `hub.json`      | [relay config/config.go:79-82]       |
| `roles.outsideDefault`                        | default    | `outside`                                  | relay `hub.json`      | [relay config/config.go:73-77]       |
| Keep one `relay.admin` member                 | fixed rule | on                                         | relay code            | [relay store/relay_roles.go:181-183] |
| Outside roles cannot hold the four admin keys | fixed rule | on                                         | contract              | [relay-v1/openapi.yaml:3655-3670]    |
| Outside collaborators on outside roles only   | fixed rule | on                                         | relay code            | [relay store/relay_roles.go:178-180] |
| Outside collaborator chat limits              | default    | fixed, as listed above (see Known gaps)    | relay code, admission | [relay chat/access.go:59-66]         |

## Known gaps

- The roles editor has no checkbox for `agents.ask`, so a role cannot be given asks from the Hub. Checked by
  comparing the editor's groups with the contract catalog. →
  [PRD-CHAT-roles-editor-all-permission-keys](../prd/PRD-CHAT-roles-editor-all-permission-keys.md)
- The editor's permission list and the outside-role exclusions are copied into the Hub. →
  [PRD-CHAT-roles-editor-all-permission-keys](../prd/PRD-CHAT-roles-editor-all-permission-keys.md)
- In a personal workspace with a company joined, the Roles screen shows nothing at all. →
  [PRD-CHAT-roles-editor-all-permission-keys](../prd/PRD-CHAT-roles-editor-all-permission-keys.md)
- New members get `staff`, which sees more than public things; there is no public-only Member role. →
  [PRD-CHAT-neutral-chat-policy](../prd/PRD-CHAT-neutral-chat-policy.md) R9
- A role template can be reset but never removed, and there is no way to switch the template pack off. →
  [PRD-CHAT-neutral-chat-policy](../prd/PRD-CHAT-neutral-chat-policy.md) R10
- Outside collaborator limits hang on admission, not on role permissions. →
  [PRD-CHAT-neutral-chat-policy](../prd/PRD-CHAT-neutral-chat-policy.md) R11–R12
- The Staff and Founder templates hold `dm.outsiders`, so their holders may DM an outside collaborator who shares a
  channel with them [relay contract/relay-v1/roles.go:48-52] [relay chat/access.go:179-185]. An outside
  collaborator's agent starts at wake `everyone`, so a member holding `agents.wakeOthers` wakes it with a mention
  [relay chat/handles.go:27, 206] [relay chat/deliveries.go:107, 111]. An outside collaborator never wakes another
  person's agent, but by a fixed check on admission, not a role permission [relay chat/deliveries.go:107, 116]. →
  [PRD-CHAT-neutral-chat-policy](../prd/PRD-CHAT-neutral-chat-policy.md) R17
- Deleting other people's messages is implied by channel management, not its own permission. →
  [PRD-CHAT-neutral-chat-policy](../prd/PRD-CHAT-neutral-chat-policy.md) R7–R8
- The literal `founder` role is checked in relay areas outside chat (work actions, requests, health, Needs,
  bootstrap staff role). → [PRD-PLUG-neutral-1-provider-seams](../prd/PRD-PLUG-neutral-1-provider-seams.md);
  the named permissions that replace them are in [PRD-CHAT-neutral-chat-policy](../prd/PRD-CHAT-neutral-chat-policy.md) R15–R16
- The channel members list styles the role badge by role id (`founder`, `contractor`).
  [apps/web/src/banneret/chat/ChannelMembers.tsx:170] → no PRD.

## Decisions

- [CHAT-02 Roles are named sets of permissions; the role templates are replaceable](../decisions/CHAT-02-roles-named-permissions.md)
