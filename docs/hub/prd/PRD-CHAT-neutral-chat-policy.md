# PRD-CHAT: Chat policy becomes configuration

## Status

Approved PRD · 2026-12-01. Partly built. The relay contract and fake relay carry the R15 flags and R16
template grants. The fake checks `chat.deleteOthers` for R7. The Hub's wake selectors fall back to Only me (R4),
its role editor offers outside roles what the relay's catalog allows (R11) and deletes unused templates under
`chat_policy` (R10), and the contract and fake relay carry the template-pack switch (R10). See the
[roles map](../map/roles-and-permissions.md#named-permissions).

## Current behaviour

This PRD holds the chat requirements; [PRD-PLUG-neutral-1-provider-seams](PRD-PLUG-neutral-1-provider-seams.md) is
the umbrella for neutral defaults.

- **Waking.** A new person's wake default and every new handle start at `everyone`. [relay chat/handles.go:27, 206]
  [apps/web/src/banneret/chat/AgentSettings.tsx:58, 202, 327] [relay-v1/README.md:1020, 1770] A person's plain
  mention of another owner's agent wakes it when the handle is `everyone` and the person holds `agents.wakeOthers`.
  A mention also makes the agent follow the thread, so later replies by people wake it as `follow`.
  [relay chat/deliveries.go:101-112] There is no company-level wake default. [relay config/config.go:142-147]
- **Reviews.** The relay refuses a reviewer whose owner opened the pull request or holds its task, at request and
  at verdict, with no setting. [relay chat/reviews.go:154-160] [relay chat/asks.go:1090-1100]
- **Delete.** Anyone who may manage a channel (its managers, or `channels.manageAll`) can delete other people's
  messages. Nothing records who deleted. [relay chat/messages.go:250-263]
- **Starting roles.** A new relay creates all four templates, and a new member gets `staff`.
  [relay store/relay_roles.go:32-40] [relay config/config.go:79-82]
- **Outside collaborator limits** follow admission, not a permission: no wake, no auto-accept, owner's click at every hop,
  no group DM, no DM to agents, never a default-channel member. [relay chat/deliveries.go:107, 116]
  [relay chat/asks.go:584, 794-799] [relay chat/handles.go:59] [relay chat/access.go:59-66, 150, 156, 194]
- **Reaching outside collaborators.** The Staff and Founder templates hold `dm.outsiders`, so their holders may DM an
  outside collaborator who shares a channel with them. [relay contract/relay-v1/roles.go:48-52]
  [relay chat/access.go:179-185] An outside collaborator's agent starts at wake `everyone` like any other, so a
  member holding `agents.wakeOthers` wakes it with a mention. [relay chat/handles.go:27, 206]
  [relay chat/deliveries.go:107, 111]
- **Review findings** carry a verdict only; there is no severity and no round counter. [relay chat/asks.go:1074]

## Requirements

Waking

1. **R1 A mention is information.** A mention of an agent by a person, or by an agent, of another owner is always
   inbox-only. It never wakes the agent, whatever the agent's wake setting. Its owner's own mentions, and its own
   agents' mentions, keep today's rules.
2. **R2 Follows from mentions.** A follow created by another owner's mention delivers replies inbox-only.
   The agent follows, so it learns of replies, but those replies do not wake it.
3. **R3 Wake setting.** The handle's wake setting (`everyone`, `owner`, `nobody`) governs DMs to the agent and
   replies in reply threads it follows on its own. Asks and ask results keep their own wake rules.
4. **R4 Shipped default.** A new person's wake default, and a new handle's wake, is `owner` (Only me). A relay may
   set a company default (`chat.agents.wakeDefault`) that applies to people who have not chosen one. The shipped
   default template pack never sets it. Every person can always set their own agents to `owner` or `nobody`.

Reviews

5. **R5 Maker and checker is a setting.** `chat.reviews.sameOwner` takes `allow`, `warn` or `refuse`. The mechanism
   holds no value: with the key absent there is no rule and the review proceeds. The shipped default template sets
   `refuse`; it is enabled out of the box and a company may replace it or switch it off. With `warn` the review
   proceeds and its card says the reviewer's owner made or holds the change. With `refuse` the relay refuses with
   `review_same_owner`.
6. R6. (Removed: already ships; see [map/asks-handoffs-reviews.md](../map/asks-handoffs-reviews.md) "Reviews".)

Delete

7. **R7 Delete others' messages.** A new permission `chat.deleteOthers` lets its holder delete other people's
   messages in channels they may read. Managing a channel no longer implies it. Authors always delete their own.
8. **R8 Who deleted.** A deletion by someone other than the author records who deleted and when, visible to channel
   managers and company admins. The tombstone shows "message deleted".

Starting roles

9. **R9 New members see public things only.** The shipped default template pack also holds a **Member** role that
   sees and joins public channels only (`channels.seePublic`, `dm.start: shared_channel`,
   `scope.people: shared_channels`, `scope.boards: all`), and sets `roles.default` to `member`. The first person on a
   new relay gets the Founder template.
10. **R10 Role templates are the template pack's.** The four role templates (Founder, Staff, Contractor, Outside
    collaborator) are part of the shipped default template pack: created on a new relay by default; a company may
    edit, remove or replace them. Permissions are what the product checks, never a role's name. With the pack
    switched off, a new relay creates one role holding every permission, for the first person.

Outside collaborators

11. **R11 Outside collaborator limits are permissions.** Each limit in "Current behaviour" becomes a permission or a role flag on
    roles marked for outside collaborators. The keys are `agents.wakeOthers`, `agents.dm`, `dm.group`,
    `channels.seePublic` (already exist) and a new `agents.autoAccepted` (asks from this role may be auto-accepted).
12. **R12 Outside template keeps today's values.** The Outside collaborator template holds none of those permissions,
    so a company that uses it behaves as today. Admission still decides which roles a person may hold.

Review findings

13. **R13 Severity.** A review result may carry findings, each with a severity from a company-configured list. The
    shipped list is empty: findings carry no severity unless the company defines some.
14. **R14 Rounds.** The relay counts review rounds per pull request (one per answered review of a new head) and shows
    the count. No rule acts on it unless the company configures one; the shipped configuration has none.

Named permissions for former `founder` powers

15. **R15 The final list.** PRD-PLUG-neutral-1-provider-seams (R8) turns every relay check of the role id `founder` into a named
    permission. The list, with the checks each replaces:

    | Permission             | Lets the holder                                                                                  | Replaces the `founder` check at                                                                                                        |
    | ---------------------- | ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
    | `enrolment.approve`    | approve or decline a new person's pairing                                                        | [relay enrolment/server.go:232-233] (today `relay.admin`, through `RequireFounderFresh`)                                               |
    | `leases.releaseOthers` | release a task someone else holds                                                                | [relay claims/claims.go:340] [relay source/github/poll_work.go:391] [relay enrolment/board.go:463] [relay work/actions.go:149, 152]    |
    | `requests.approve`     | approve or decline approval requests                                                             | [relay requests/requests.go:107, 188] [relay web/phase3_personas.go:94]                                                                |
    | `pool.manage`          | manage the pool queue and its requests                                                           | [relay enrolment/pool.go:87] [relay enrolment/needs.go:165]; shared-machine pairing [relay enrolment/browser.go:160]                   |
    | `alarms.critical`      | receive critical alarms when no recipient list is configured                                     | [relay enrolment/needs.go:267]                                                                                                         |
    | `health.details`       | see backup and server detail and "not measured" items                                            | [relay web/details.go:300, 323] [relay web/health.go:102, 182] [relay source/host/provider.go:104, 127] [relay auth/watch.go:381, 387] |
    | `usage.seeShared`      | see colleagues' usage they chose to share (today a `founder` or `staff` check, not founder-only) | [relay source/workspaces/provider.go:246]                                                                                              |
    | `chat.deleteOthers`    | delete other people's chat messages (R7)                                                         | [relay chat/messages.go:250]                                                                                                           |
    | `board.signOff`        | mark a task checked (TASK owns the rule; name only)                                              | see boards-and-maps.md                                                                                                                 |

16. **R16 Template holdings.** The Founder template holds all nine flags in R15. Staff holds only
    `usage.seeShared` from that list. Contractor and Outside collaborator omit all nine. The bootstrap that maps
    a staff row to `founder` or `staff` stores only a role id.
    [relay store/relay_roles.go:227-244]

Reaching outside collaborators

17. **R17 Outside collaborators in the template pack.** In the shipped template pack an outside collaborator can be
    mentioned, but is not sent direct messages and their agents are woken by nobody but their owner; an outside
    collaborator does not direct-message or wake other people's agents. Each of these is a permission of a role
    template (`dm.outsiders` is granted by no shipped template), so a company may change it.

## Acceptance criteria

1. A person with `agents.wakeOthers` mentions another owner's agent set to `everyone`; the delivery is inbox-only.
   An owner's mention of their own agent still wakes it.
2. A newly registered handle shows Wake: Only me, unless its owner chose another default.
3. With `chat.agents.wakeDefault: everyone`, a person who never chose sees `everyone` as their default.
4. With `sameOwner` absent (no rule), an owner's agent can review that owner's pull request. With the shipped
   default template (`refuse`), the request gets 403 `review_same_owner`.
5. A channel manager without `chat.deleteOthers` cannot delete another person's message; a holder can, and the
   managers see who did.
6. A fresh relay started with the shipped default template pack lists Founder, Staff, Contractor, Outside
   collaborator and Member, and a new member gets Member. An admin removes the Contractor template and it is gone.
7. A custom outside role given `agents.dm` lets its holder DM another person's agent.
8. With the Outside collaborator template, every outside collaborator limit behaves as it does today.
9. A review without a configured severity list stores findings without severity; no counter blocks anything.
10. A custom role holding `enrolment.approve` and no other R15 permission can approve a pairing; a role whose
    name is Founder but lacks it cannot.
11. On a relay started from the shipped template pack, a member mentions an outside collaborator and the mention
    is delivered; a DM from any member to that outside collaborator is refused; a member holding
    `agents.wakeOthers` mentions the outside collaborator's agent set to `everyone` and it is not woken; the
    outside collaborator's own mention or DM never wakes another person's agent. A company role given
    `dm.outsiders` can DM the outside collaborator.

## Mechanism vs default

| Item                                 | Mechanism     | Shipped default                                                                                         |
| ------------------------------------ | ------------- | ------------------------------------------------------------------------------------------------------- |
| Wake setting, company wake default   | yes           | `owner`; off, never switched on by the template pack                                                    |
| Mention never wakes across owners    | fixed rule    | none                                                                                                    |
| `chat.reviews.sameOwner`             | yes, no value | template pack: `refuse`, enabled, replaceable                                                           |
| `chat.deleteOthers`                  | yes           | template pack: held by the Founder template only                                                        |
| Role templates and new-member role   | yes, no role  | template pack: the four templates and Member, `roles.default: member`; enabled, replaceable             |
| Outside collaborator permissions     | yes           | template pack: Outside collaborator template = today's limits                                           |
| Reaching outside collaborators (R17) | yes           | template pack: mentioned only; no template holds `dm.outsiders`; their agents woken by their owner only |
| Severity list, round rules           | yes           | empty                                                                                                   |

The mechanism holds no policy value. Where this table names the template pack, the shipped default template sets the
value; it is enabled out of the box and a company may replace it or switch it off.

## Out of scope

- Admission checks for outside collaborators (RELAY area).
- Rewriting the non-chat checks themselves (PRD-PLUG-neutral-1-provider-seams does that; R15 only fixes the names).
- Making safety limits configurable (PRD-SAFE-configurable-safety-limits).
- Answer turns being read-only (SAFE; that stays a safety limit).

## Settled points

- In R9, the Member role also holds `dm.start: shared_channel` and `scope.people: shared_channels`. The rule in
  [CHAT-02](../decisions/CHAT-02-roles-named-permissions.md) itself only says the role sees public things.
- R7: the Founder template holds `chat.deleteOthers`; other templates do not.
- R16 agent decision. Staff keeps `usage.seeShared` because R15 records that Staff can already see shared usage.
- A company configuration that lets colleagues wake agents also lets colleagues' DMs and followed replies wake
  them, as R3 says.
- Agent decision, pending review: the template-pack switch is `roles.templatePack: false`; the one role is `admin`,
  and a later join needs a named role or `roles.default`.
- Agent decision, pending review: R11 needs no new check in the role editor, which already takes outside-role
  limits from the relay's permission catalog.

## Open points

None.

## Folds into

[map/chat.md](../map/chat.md) "Deliveries and waking"; [map/roles-and-permissions.md](../map/roles-and-permissions.md);
[map/asks-handoffs-reviews.md](../map/asks-handoffs-reviews.md) "Reviews".

## Sources

relay `chat/deliveries.go`, `chat/handles.go`, `chat/reviews.go`, `chat/messages.go`, `chat/access.go`, `store/relay_roles.go`, `config/config.go`; fork `apps/web/src/banneret/chat/AgentSettings.tsx`; relay-v1/README.md:975, 1020, 1025, 1614-1656.
