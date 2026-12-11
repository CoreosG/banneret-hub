# Roles and chat permissions

**Status:** Approved · 2026-12-01

> Reflects fork `3435387e59` and relay `ce6ec4346`. Map = shipped and approved.

## What it is

Every person on a relay has an **admission** and one **role**. Admission says whether they may enter at all and
in which capacity: `member` (a member of the organisation) or `outside` (an outside collaborator with a named
grant). The role is a named set of **permissions**. The role, the channel's own rules and the person's repository
access together decide what the person can see and do. An agent never has more rights than its owner.
[relay-v1/README.md:971-1008] [relay-v1/README.md:1105]

Roles work like a team chat's roles: the shipped default template pack holds four role templates, and a company
admin (a person with `relay.admin`) edits them, resets them, creates custom roles and assigns roles. [relay store/relay_roles.go:76-223] [decisions/CHAT-02]

Admission checks for outside collaborators (grant, two-factor check, network identity, recheck timers) are the
relay's: see [workspaces-and-enrolment.md](workspaces-and-enrolment.md).

## Parts

| Part               | Where it lives                                                                                                                                      | What it does                                                                                                  |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Permission catalog | contract `RolePermissions` and `PermissionKey` [relay-v1/openapi.yaml:3583-3637, 3732-3798]                                                         | The keys a role may hold; the optional `GET /roles` catalog describes each for an editor                      |
| Role templates     | relay `contract/relay-v1/roles.go:47-66`                                                                                                            | Founder, Staff, Contractor, Outside collaborator                                                              |
| Role store         | relay `store/relay_roles.go:16-21`, tables `relay_roles(id, definition)` and `relay_role_assignments(person, role)` in the relay database           | Definitions and explicit assignments                                                                          |
| Role calls         | relay `enrolment/roles.go:36-115`                                                                                                                   | `GET /roles`, `PUT /roles/{id}`, `DELETE /roles/{id}`, `POST /roles/{id}/reset`, `PUT /staff/{personId}/role` |
| Roles screen       | web `apps/web/src/banneret/chat/Roles.tsx`, `PermissionControls.tsx`, shown in Settings → Accounts [apps/web/src/banneret/AccountsSettings.tsx:117] | List, edit, duplicate, reset, delete and assign roles                                                         |
| Permission checks  | relay `chat/**`, `enrolment/**`                                                                                                                     | `Role.Has(key)` at each action                                                                                |
| Safeguards screen  | web `apps/web/src/banneret/Safeguards.tsx`, wire shapes `packages/contracts/src/banneretSafeguards.ts`                                              | Sets a role's `safeguards`; tells a member what their role turns on                                           |

## Behaviour

### The permission catalog

Boolean keys (on when `true`): [relay-v1/openapi.yaml:3587-3625] [relay-v1/README.md:977-993]

| Key                                                        | Lets the holder                                                                                                                          | Checked at                                                                                                                                   |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `channels.seePublic`                                       | find and read public channels; be added to default channels                                                                              | [relay chat/access.go:61, 194]                                                                                                               |
| `channels.createPublic` / `channels.createPrivate`         | create a public / private channel                                                                                                        | [relay chat/conversations.go:149-158]                                                                                                        |
| `channels.invite`                                          | add people where the channel's `invite` is `members`                                                                                     | [relay chat/access.go:130]                                                                                                                   |
| `channels.manageAll`                                       | manage every channel                                                                                                                     | [relay chat/access.go:125]                                                                                                                   |
| `channels.openToOutside`                                   | let outside collaborators into a channel                                                                                                 | [relay chat/access.go:126] [relay chat/conversations.go:159-161]                                                                             |
| `channels.directoryAll`                                    | see private channels' directory entries; with `channels.manageAll`, also archive or join them                                            | [relay chat/access.go:89-96] [relay chat/conversations.go:200-205, 386]                                                                      |
| `dm.group`                                                 | start a DM with more than two people                                                                                                     | [relay chat/access.go:156]                                                                                                                   |
| `dm.outsiders`                                             | DM an outside collaborator                                                                                                               | [relay chat/access.go:179]                                                                                                                   |
| `agents.mention`                                           | mention other people's agents and find their handles                                                                                     | [relay chat/handles.go:387]                                                                                                                  |
| `agents.dm`                                                | DM another person's agent                                                                                                                | [relay chat/access.go:150]                                                                                                                   |
| `agents.ask`                                               | ask other agents and, through an agent, a person; answer an ask for an agent; offer hand-offs; also gates the ask and hand-off MCP tools | [relay chat/asks.go:749, 1072, 1133-1137] [relay chat/asks_person.go:82] [relay chat/handoffs.go:412] [relay enrolment/agent_tools.go:19-28] |
| `agents.wakeOthers`                                        | wake another person's agent that is set to `everyone`                                                                                    | [relay chat/deliveries.go:107]                                                                                                               |
| `hub.team` / `hub.health` / `hub.pool` / `hub.machinesAll` | see Team, Health, Pool, colleagues' named machines                                                                                       | [relay enrolment/machines.go:87, 220, 231-241]                                                                                               |
| `relay.admin`                                              | manage roles and assignments; set the company wake pause                                                                                 | [relay enrolment/roles.go:50-51] [relay chat/asks.go:191]                                                                                    |

Valued keys:

| Key            | Values                                              | Meaning                                                                                                                             |
| -------------- | --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `dm.start`     | `anyone`, `shared_channel`, `nobody` (absent = off) | Whom the holder may DM, and be DMed by [relay chat/access.go:164-188]                                                               |
| `scope.people` | `all`, `shared_channels`                            | Which people the holder may see by name, and ask through an agent [relay chat/asks_person.go:29]                                    |
| `scope.boards` | `all` or a list of board ids                        | Which boards the holder sees; intersected with repository grants [relay contract/relay-v1/roles.go:68-81] [relay-v1/README.md:1012] |

`me.permissions` lists the caller's enabled keys; a valued key appears as `key:value`, one entry per board for
`scope.boards`. A Hub ignores keys it does not know. [relay contract/relay-v1/roles.go:26-46] [relay-v1/README.md:993]

`GET /roles` may also return `catalog`: for each key its id, type (`flag`, `choice`, `boards`), plain label,
group, whether a role for outside collaborators may hold it, and for a `choice` its values with their labels.
Array order is the order of groups and keys. The field is optional. The relay serves it. [relay-v1/README.md:995-1006]
[relay-v1/openapi.yaml:3736-3798] [relay enrolment/roles.go:116-122] [relay contract/relay-v1/catalog.go]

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
styles the badge of the `founder` and `contractor` roles differently. See Known gaps.

### Named permissions

The relay contract and fake relay define ten optional flags. A role grants a flag by storing `true` and
clears it by omitting the key on save. Role writes and reads exclude these flags on roles marked for
outside collaborators. A relay that exposes the flags lists the supported keys in authenticated `me.namedPermissions` and
the caller's grants in `me.permissions`.
[relay-v1/openapi.yaml](../../banneret/relay-v1/openapi.yaml)
[relay-v1/examples/roles.json](../../banneret/relay-v1/examples/roles.json)
[packages/banneret-relay-fake/src/roles.ts](../../../packages/banneret-relay-fake/src/roles.ts)

| Flag                   | Catalog group   | Operation                                                      | Template grants  |
| ---------------------- | --------------- | -------------------------------------------------------------- | ---------------- |
| `enrolment.approve`    | Relay           | Decide new-person pairings                                     | Founder          |
| `leases.releaseOthers` | Work and people | Release a lease someone else holds                             | Founder          |
| `leases.takeover`      | Work and people | Request a task takeover with the required tracker rights       | Founder template |
| `requests.approve`     | Work and people | Decide approval requests                                       | Founder          |
| `pool.manage`          | Relay           | Manage the pool queue, limits and host pairings                | Founder          |
| `alarms.critical`      | Relay           | Receive critical alarm needs when the recipient list is absent | Founder          |
| `health.details`       | Hub pages       | See backup and server details and items marked not measured    | Founder          |
| `usage.seeShared`      | Hub pages       | See usage colleagues choose to share                           | Founder, Staff   |
| `chat.deleteOthers`    | Channels        | Delete messages by others in a channel the holder can read     | Founder          |
| `board.signOff`        | Work and people | Mark a task checked                                            | Founder          |
| `staff.tools`          | Work and people | Read company tooling, legacy requests and persona records      | Founder, Staff   |

Contractor and Outside collaborator hold none of these flags. Banneret Hub uses the advertised
`leases.releaseOthers` for tracker lease folding. To show pool management, the app needs both
the `pool.manage` permission and the `pool_manage` section. When the relay omits the corresponding
key from `me.namedPermissions`, the app uses its `relay.admin` access checks.
[apps/server/src/banneret/lease/LeaseService.ts:223-232; apps/web/src/banneret/useEnterpriseFeed.ts:28-37]

The fake enforces the named flags for the lease fold, pool management and host pairings, critical alarm
needs, unmeasured health items, chat deletion and the Checked fixture. Its new-member approvals use
test controls. It offers no general approval-request or shared-usage reads.
[relay-v1/FAKE.md](../../banneret/relay-v1/FAKE.md)

### Rules for roles

- A role id matches `^[a-z][a-z0-9_]{0,31}$`. [relay-v1/openapi.yaml:3567-3569]
- A role marked **for outside collaborators** cannot hold `relay.admin`, `channels.manageAll`,
  `channels.openToOutside`, `channels.directoryAll` or the nine named flags above.
  [relay-v1/openapi.yaml](../../banneret/relay-v1/openapi.yaml)
- An outside collaborator may hold only a role marked for outside collaborators, else 409 `role_not_for_outside`.
  An outside collaborator on a role not so marked is treated as inactive. [relay store/relay_roles.go:178-180, 203-205]
  [relay enrolment/roles.go:177]
- At least one member (not outside) keeps `relay.admin`. A change that would leave none is refused with 409
  `role_in_use`. [relay store/relay_roles.go:181-183, 206-208]
- A template can be edited and reset, never deleted. A custom role can be deleted only while nobody holds it and
  it is not a configured default. [relay store/relay_roles.go:185-199]
- Every role call needs `relay.admin` and a member admission, else 403 `role_permission_missing`.
  [relay enrolment/roles.go:50-51] [relay store/relay_roles.go:144-164]
- Each successful write sends `roles.changed`; Hubs refetch capabilities. [relay-v1/README.md:1008]
- Changing a role keeps existing channel memberships. [relay-v1/README.md:1105] [apps/web/src/banneret/chat/Roles.tsx:320-328]

### Which role a person starts with

`roles.default` names the role a new member gets and `roles.outsideDefault` the role a new outside collaborator
gets. [relay config/config.go:67-86] See Known gaps for the shipped values.

| Role assignment (persistent) | Event                               | Next                                                  |
| ---------------------------- | ----------------------------------- | ----------------------------------------------------- |
| none                         | person admitted                     | the configured default for their admission            |
| any                          | an admin assigns a role             | that role, if allowed for the admission               |
| any                          | the person's `staff` row is deleted | assignment deleted [relay store/relay_roles.go:19-21] |

### Agents and roles

An agent's right is its owner's right and the agent rule, never more. [relay-v1/README.md:1092-1102] Agents
never join, request, invite, manage or open DMs themselves. Asks start from the person the chain started from:
that person needs `agents.ask` at every hop. [relay chat/asks.go:745-752]

The owner of the agent that acts needs `agents.ask` too. Which calls need it, and what the relay checks about the
asked agent's owner, are in [asks-handoffs-reviews.md](asks-handoffs-reviews.md), "The permission for asks".

### Outside collaborators in chat

These limits follow from admission `outside`, not from a role permission:
[relay chat/access.go:59-66, 150, 156, 176-182, 194] [relay chat/deliveries.go:107, 116] [relay chat/asks.go:584, 794-799]

- They are never added to default channels and see a public channel only when it is `listed`.
- They cannot start group DMs, DM agents, or DM each other unless `chat.outside.dmEachOther` is on.
- Their messages never wake another person's agent, including through an answer.
- No auto-accept rule opens an ask they make or started; the answering owner must click.

See Known gaps.

### The Roles screen

- Shown in Settings → Accounts, to a holder of `relay.admin`, while a company workspace is active.
  [apps/web/src/banneret/chat/Roles.tsx:40-63]
- The section is blank when the connection lacks the maintain scope, or when the relay does not offer the `roles`
  section in its feed. [apps/web/src/banneret/chat/Roles.tsx:50]
- The editor shows one control per catalog key, grouped and labelled as the catalog says: a checkbox for a
  `flag`, a choice with **Off** for a `choice`, and a text field of `all` or board ids for `boards`. A type it
  does not know gets no control. [apps/web/src/banneret/chat/PermissionControls.tsx:36-149]
- The Hub holds no permission list of its own. When the relay sends no catalog, the editor shows **This relay
  doesn't list its permissions; update the relay.** in place of the permission controls. The role's name,
  **For outside collaborators** and the other actions stay usable. A save sends the stored permissions unchanged,
  also after ticking that box, and the relay decides whether it accepts them.
  [apps/web/src/banneret/chat/Roles.tsx:142, 308-319]
- Ticking **For outside collaborators** clears and disables exactly the keys the catalog does not allow on such
  a role. [apps/web/src/banneret/chat/Roles.tsx:290-307]
- A key the editor shows no control for, and a board list nobody typed in, are saved as stored.
  [apps/web/src/banneret/chat/PermissionControls.tsx:15-34]
- The Hub reads a role value of any kind and sends it back as it is; the relay decides which values it accepts.
  So a value the Hub does not understand never stops the role list from loading.
  [packages/contracts/src/banneretChat.ts:781-786]
- A `choice` value the catalog does not list shows as an extra choice marked **(not in list)**. A `boards` value
  that is neither `all` nor a list of board ids is shown read-only, marked **(not a board list)**, until the
  person presses **Replace**; the field then starts empty, and saving it empty turns the key off. A `flag` that
  holds anything but `true` shows unticked and is saved as stored.
  [apps/web/src/banneret/chat/PermissionControls.tsx:58-68, 69-121, 131-142]
- Actions: New role, Duplicate, Save role, Reset to template (templates) or Delete role (custom), Assign role.
  [apps/web/src/banneret/chat/Roles.tsx:165-172, 329-400]
- In a workspace without a company (Default, or a workspace that is not a company), with this machine joined
  to a company, the section says **Switch to <workspace name> to manage roles** for each company where the
  person holds `relay.admin`, one line per company. **Switch** switches workspace and opens that company's role
  list. [apps/web/src/banneret/chat/Roles.tsx:68-113]
- A person who is joined but does not hold `relay.admin` reads **Company admins manage roles.**, so the
  "Workspace roles" settings search never lands on a blank section for them.
  [apps/web/src/banneret/chat/Roles.tsx:49, 64-66, 90]
- With no company joined, the section offers **Join**. [apps/web/src/banneret/chat/Roles.tsx:114-132]

### Safeguards

A role may carry `safeguards`: tools and MCP servers that ask first (with how long a card waits), device
confirmation, and reach across workspaces. Absent means off.
[packages/contracts/src/banneretSafeguards.ts]

- Settings → Accounts shows **Safeguards** below Roles, only in a company workspace and only to a holder of
  `relay.admin` on a connection with the maintain scope. [apps/web/src/banneret/Safeguards.tsx]
- Each change saves at once through `PUT /roles/{id}`, on top of the role as the relay holds it then. The screen
  sends the whole `safeguards` object, or `{}` when no tool is listed and both switches are off.
- A save without `safeguards` keeps the stored value, so the Roles screen never sends it.
- The Add list offers the Hub's write tools, the company's MCP servers (keyed `mcp:<id>`) and this machine's own.
  One whose calls skip the Hub is marked **Can't be enforced**. What a member's Hub does with the list is on
  [safety](safety.md#safeguards).
- A relay that refuses the field, or accepts the save and returns something else, gets an error that nothing
  changed.
- Settings → Banneret shows a member one line naming what their role turns on, for the company workspace that is
  picked. With nothing on, there is no line. [apps/web/src/banneret/FeatureSettings.tsx]

## Interactions

- `GET /roles` → role details with live member counts, and optionally the permission catalog.
  `PUT /roles/{id}` `{name, forOutside, permissions}`.
  `DELETE /roles/{id}`. `POST /roles/{id}/reset`. `PUT /staff/{personId}/role` `{roleId}`.
  [relay-v1/openapi.yaml:32-139] [relay enrolment/roles.go:38]
- The capabilities document carries `me: {id, login, role, admission, permissions}`; a `roles` section appears
  only for a `relay.admin` member. [relay enrolment/machines.go:229, 242-244]
- Chat member entries carry each person's role reference and admission. [relay chat/conversations.go:331-342]

## Mechanism and shipped defaults

| Setting or rule                             | Kind       | Shipped value                              | Where it is set       | Source                               |
| ------------------------------------------- | ---------- | ------------------------------------------ | --------------------- | ------------------------------------ |
| Role templates                              | default    | all four created at start (see Known gaps) | relay code            | [relay store/relay_roles.go:32-40]   |
| `roles.default`                             | default    | `staff` (see Known gaps)                   | relay `hub.json`      | [relay config/config.go:79-82]       |
| `roles.outsideDefault`                      | default    | `outside`                                  | relay `hub.json`      | [relay config/config.go:73-77]       |
| Keep one `relay.admin` member               | fixed rule | on                                         | relay code            | [relay store/relay_roles.go:181-183] |
| Outside roles cannot hold restricted flags  | fixed rule | on                                         | contract              | [relay-v1/openapi.yaml:3659-3674]    |
| Outside collaborators on outside roles only | fixed rule | on                                         | relay code            | [relay store/relay_roles.go:178-180] |
| Outside collaborator chat limits            | default    | fixed, as listed above (see Known gaps)    | relay code, admission | [relay chat/access.go:59-66]         |

## Known gaps

- Device confirmation does not yet ask when an unconfirmed device opens or reads a company thread. →
  [PRD-SAFE-workspace-policy-per-role](../prd/PRD-SAFE-workspace-policy-per-role.md) H5
- A connection without the maintain scope, to a person who holds `relay.admin`, gets a blank Roles section; so does a relay that does not offer the `roles` section.
  [apps/web/src/banneret/chat/Roles.tsx:50, 91] → no PRD.
- New members get `staff`, which sees more than public things; there is no public-only Member role. →
  [PRD-CHAT-neutral-chat-policy](../prd/PRD-CHAT-neutral-chat-policy.md) R9
- The reference relay can reset a role template but not remove it, and cannot switch the template pack off. The
  contract and fake relay do both: under `chat_policy` an admin removes an unused template, which the Hub's role
  editor offers as **Delete role**, and `roles.templatePack: false` creates one `admin` role with every
  permission. [relay-v1/README.md](../../banneret/relay-v1/README.md#roles)
  [apps/web/src/banneret/chat/Roles.tsx] →
  [PRD-CHAT-neutral-chat-policy](../prd/PRD-CHAT-neutral-chat-policy.md) R10
- On the reference relay, outside collaborator limits hang on admission, not on role permissions. The Hub's role
  editor already takes what an outside role may hold from the relay's catalog. →
  [PRD-CHAT-neutral-chat-policy](../prd/PRD-CHAT-neutral-chat-policy.md) R11–R12
- The Staff and Founder templates hold `dm.outsiders`, so their holders may DM an outside collaborator who shares a
  channel with them [relay contract/relay-v1/roles.go:48-52] [relay chat/access.go:179-185]. An outside
  collaborator's agent starts at wake `everyone`, so a member holding `agents.wakeOthers` wakes it with a mention
  [relay chat/handles.go:27, 206] [relay chat/deliveries.go:107, 111]. An outside collaborator never wakes another
  person's agent, but by a fixed check on admission, not a role permission [relay chat/deliveries.go:107, 116]. →
  [PRD-CHAT-neutral-chat-policy](../prd/PRD-CHAT-neutral-chat-policy.md) R17
- The reference relay applies named guards internally but omits their flags in its public role contract.
  Role edits preserve the internal grants. [relay internal/hub/contract/relay-v1/roles.go:10-91;
  relay internal/hub/enrolment/machines.go:233]
  [provider seams PRD](../prd/PRD-PLUG-neutral-1-provider-seams.md)
- The channel members list styles the role badge by role id (`founder`, `contractor`).
  [apps/web/src/banneret/chat/ChannelMembers.tsx:169] → no PRD.

## Decisions

- [CHAT-02 Roles are named sets of permissions; the role templates are replaceable](../decisions/CHAT-02-roles-named-permissions.md)
