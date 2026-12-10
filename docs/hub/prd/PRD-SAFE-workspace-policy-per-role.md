# PRD-SAFE: Company workspace policy, set per role

## Status

Pending approval. Not built. Design: [mockup](../mockups/workspace-policy-groups/index.html).
Every choice below is an agent decision, pending approval, unless it cites an approved decision.

## Current behaviour

- `apps/server/src/banneret/workspacePolicy.ts` resolves four mechanisms for a target (workspace, thread,
  project, session): `approvals`, `personAuthority`, `deviceConfirmation`, `crossWorkspaceGrants`. Every gate
  asks it ([safety](../map/safety.md)).
- `WorkspacePolicySource` has no provider outside tests, so every mechanism resolves off on every machine. A
  Hub behaves like T3 Code: no approval cards, no held calls, no device codes, no grant requests.
- Held calls wait at most ten minutes or until their turn ends; the ten minutes is a constant.
- `hasWorkspacePolicy` is true whenever any provider is installed, whatever it returns.

## The rule this PRD keeps

Security mechanisms are off by default. A personal machine, a Personal or Solo workspace, and a company
workspace whose company turned nothing on behave exactly like T3 Code. A company may turn mechanisms on,
per role. Nobody does anything new on their own machine unless their company turned something on for them.

## Requirements

### Data model

1. **R1. Groups are roles.** A group is an existing relay role ([CHAT-02](../decisions/CHAT-02-roles-named-permissions.md)).
   Each person has exactly one role, so no two groups ever disagree about one person. No new group entity, no
   person list, no per-person override.
2. **R2. Where it lives.** The relay. Each role definition gains one optional object, `workspacePolicy`, beside
   `permissions`. It is not a permission key: permissions let the holder do something, these mechanisms hold
   the holder's agents back. The role definition is already a JSON value in the relay store, so the field
   needs no table, column or schema version change. Not `hub.json`: it is read strictly and needs a restart.
3. **R3. Shape.** Every key is optional. Absent means off.

   ```json
   "workspacePolicy": {
     "approvals": { "on": true, "expiryMinutes": 10 },
     "deviceConfirmation": { "on": true },
     "crossWorkspaceGrants": { "on": true },
     "personAuthority": { "on": true }
   }
   ```

   `expiryMinutes` is one of 2, 5, 10, 30, absent means 10. The other held-call bounds stay fixed rules: a
   held call also ends when its turn ends, and a thread holds at most 20 waiting calls.
4. **R4. What each mechanism covers.** One switch per mechanism; the existing gates map as follows.

   | Mechanism (screen label) | Gates it turns on |
   | --- | --- |
   | `approvals` (Approval cards) | exact-call holds for Hub writes, Banneret settings rows and company tool policy, gateway tool approvals and **Allow Auto for this server**, linked-write proofs, recipe publishing, thread moves and hand-off imports |
   | `deviceConfirmation` (Confirm new devices) | confirmation codes for paired devices and links, owner confirmation of linked machines, `banneret device` commands |
   | `crossWorkspaceGrants` (Reach across workspaces) | agents need a person's grant to reach threads in another workspace on the same machine |
   | `personAuthority` (Person-only changes) | sensitive app actions need a confirmed person's session, not an agent's or the CLI's |

5. **R5. Shipped defaults.** The template pack's four role templates carry no `workspacePolicy`. A new relay,
   including one started from the shipped configuration, has every mechanism off for everyone.

### Delivery and resolution

6. **R6. Served to each member, signed.** The relay resolves the caller's role and serves only that member's
   effective object as `workflow.workspacePolicy` in the enrolled capabilities response. It rides the existing
   machinery: signing and pinning, the last valid policy, `capabilitiesVersion`, the `ETag`, and
   `capabilities.changed`. A Hub never sees another role's settings.
7. **R7. A change reaches each Hub** through the events that exist: a role edit already sends `roles.changed`,
   and a role assignment sends it too; each enrolled Hub then refetches capabilities. A Hub that was offline
   reads the change on its next capabilities read.
8. **R8. Additive only.** The relay sends `workflow.workspacePolicy` only once it supports it. A Hub ignores the
   key while it does not know it, and a relay that never sent it resolves off. No migration, no compatibility
   path.
9. **R9. Unreadable policy.** A relay that never advertised the key: off. A malformed object after support is
   known: the last valid object for that enrolment and member stays in force, as for feature locks. It never
   turns a mechanism on that was not on before, and a Personal or Solo workspace never fails closed.
10. **R10. Hub provider.** The Hub installs one `WorkspacePolicySource`. For a target it finds the workspace
    (the workspace id, or the thread's or project's workspace from its repository identity, as the Banneret
    settings resolver does), then that workspace's relay, then the kept object. Default, Personal and Solo
    workspaces, and a target whose workspace has no relay, resolve off.
11. **R11. Machine-wide checks.** Some checks have no workspace: pairing a device, the device CLI, the first
    device, and listing grants. A paired device and a local agent reach every workspace on the machine. These
    checks resolve on when any company workspace this machine has joined turns the mechanism on for its owner.
    See Open points 1.
12. **R12. `hasWorkspacePolicy`** means "some joined company workspace turns at least one mechanism on for this
    owner", not "a provider is installed". A machine with no such workspace shows no approval stream and no
    Cross-workspace access section, as today.
13. **R13. Expiry.** The held-call deadline is `created + expiryMinutes` of the call's workspace, or the end of
    its turn, whichever is first. An expired card says why and offers **Dismiss**, as today. Held calls never
    stall work: an unanswered call fails back to the agent as a refusal.

### Who changes it

14. **R14. Only `relay.admin`.** The same people who edit roles. The calls are the existing `PUT /roles/{id}`
    (the body gains the optional object) and `POST /roles/{id}/reset`. No agent tool can change it.
15. **R15. Where.** Settings → Accounts, a **Workspace policy** section beside **Roles**, shown only in a company
    workspace and only to a holder of `relay.admin`. Others see nothing. See the mockup.
16. **R16. Turning off.** Turning a mechanism off applies on the next capabilities read. Calls already held
    finish as the map describes; saved grants and confirmed devices are kept, dormant.

### What a member sees

17. **R17. Nothing, until something is on for their role.** Then only the mechanism that is on:
    - Approval cards: a **Review** banner in the composer and rows in **Needs you** for calls waiting on them;
      each card shows when it expires.
    - Confirm new devices: a six-digit code on a newly paired phone or browser, confirmed from a device they
      already use.
    - Reach across workspaces: an agent asking for another workspace waits for **Confirm** in Settings →
      Environments → Cross-workspace access.
    - Person-only changes: sensitive settings refuse agents and the CLI with a plain reason.
18. **R18. Each member sees what is on for them** in Settings → Banneret, one quiet line under the workspace
    name: `Your company turned on: Approval cards (10 min), Confirm new devices.` No line when nothing is on.
19. **R19. No tracking.** Cards are answered by the agent's owner on their own Hub. Decisions stay on that
    machine; the relay gets no record of who approved what or when
    ([UI-01](../decisions/UI-01-no-human-activity-tracking.md)).

## Acceptance criteria

1. A machine that has joined no company runs a thread with a write tool: no card, no held call, no device code,
   no grant request, and Settings shows no Workspace policy section.
2. A company workspace whose relay serves no `workspacePolicy`: same as 1.
3. An admin turns Approval cards on for one role with 5 minutes. A member of that role sees a card on their next
   write within one capabilities refetch; a member of another role sees none. An unanswered card expires after
   5 minutes and the agent gets a refusal.
4. The same member's thread in their Personal workspace runs the same write with no card.
5. Moving the member to another role turns their cards off on the next capabilities read, with no restart.
6. A person without `relay.admin` gets 403 on a role write that changes `workspacePolicy`, and sees no section.
7. A malformed `workspacePolicy` after a valid one keeps the valid one; a relay that never sent one stays off.
8. Confirm new devices on for the owner's role: pairing a new phone to that machine asks for a code. Off: no code.

## Map pages this folds into

[safety](../map/safety.md), [roles and permissions](../map/roles-and-permissions.md),
[machines and environments](../map/machines-and-environments.md), [orchestrators](../map/orchestrators.md),
[relay data and configuration](../map/relay-data-and-config.md); relay contract `relay-v1/README.md`
(Workflow document, Roles).

## Open points

| # | Question | Agent's default |
| - | --- | --- |
| 1 | Machine-wide checks (R11): joining a company that turns on device confirmation also asks for codes for devices that only use the owner's Personal workspace on that machine. Acceptable, or scope pairing per workspace? | Accept: a paired device can reach every workspace on the machine, so the code protects the company's threads too. |
| 2 | Should `personAuthority` be its own switch, or always follow Confirm new devices? It only means something once devices are confirmed. | Own switch, shown under device confirmation, disabled while that is off. |
| 3 | Is a role-wide setting enough, or does a company need one value per workspace project? | Role-wide; nothing per project until a company asks. |
| 4 | Should an admin see how many members each setting affects? Member counts already show on Roles. | Show the role's member count only; no per-person list. |
| 5 | "Workspace policy" is the term in code; the screen could say **Safeguards** instead. | Keep "Workspace policy"; add it to the glossary when this ships. |
| 6 | The relay half (role field, serving the key) lives in the relay code; who builds it and in what order relative to the Hub provider. | Relay first; the Hub provider is a no-op until a relay serves the key. |
