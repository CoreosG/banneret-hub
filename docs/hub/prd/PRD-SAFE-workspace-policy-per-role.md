# PRD-SAFE: Safeguards, set per role

## Status

Approved PRD · 2026-12-10, approved by the approver in PR #568. The Hub part is built
([safety map](../map/safety.md#safeguards)). Build order: the relay part first, then the Hub. Design: [mockup](../mockups/workspace-policy-groups/index.html).

## Current behaviour

- `apps/server/src/banneret/workspacePolicy.ts` resolves four mechanisms for a target (workspace, thread,
  project, session): `approvals`, `personAuthority`, `deviceConfirmation`, `crossWorkspaceGrants`. Every gate
  asks it ([safety](../map/safety.md)).
- `WorkspacePolicySource` has no provider outside tests, so every mechanism resolves off on every machine. A
  Hub behaves like T3 Code: no approval cards, no held calls, no device codes, no grant requests.
- With `approvals` on, every Hub write and every gateway tool would wait for a card, sensitive tools always ask,
  and a company could set rows through `workflow.toolPolicy`. Held calls wait at most ten minutes (a constant)
  or until their turn ends.
- `hasWorkspacePolicy` is true whenever any provider is installed, whatever it returns.

## The rule this PRD keeps

Security mechanisms are off by default. A personal machine, a Personal or Solo workspace, and a company
workspace whose company turned nothing on behave exactly like T3 Code. A company turns safeguards on per role.
Nobody does anything new on their own machine unless their company turned something on for their role.

## The model

- **Groups are roles.** A group is an existing relay role
  ([CHAT-02](../decisions/CHAT-02-roles-named-permissions.md)). Each person has exactly one role, so two groups
  never disagree about one person. There is one setting per role: no per-project, per-person or per-workspace
  override.
- **Three safeguards per role:**
  1. **Approvals:** a list of tools and MCP servers, each **Runs on its own** or **Asks first**, plus the card
     expiry. Everything not listed runs on its own.
  2. **Device confirmation:** a device must be confirmed before it reaches this company workspace's threads.
     This also makes sensitive changes in the workspace person-only.
  3. **Reach across workspaces:** an agent in this workspace needs its person's OK before it reaches threads in
     another workspace on the same machine.
- **Approval list keys.** One key per entry:

  | Key                   | Matches                             | Example                    |
  | --------------------- | ----------------------------------- | -------------------------- |
  | a built-in tool name  | that Hub tool, as an agent calls it | `banneret_thread_move`     |
  | `mcp:<server>`        | every tool of that MCP server       | `mcp:tracker`              |
  | `mcp:<server>/<tool>` | one tool of that MCP server         | `mcp:tracker/create_issue` |

  `<server>` is the server's name as the Hub lists it (a plugin source or an upstream gateway server). The most
  specific key wins: `mcp:<server>/<tool>`, then `mcp:<server>`, then nothing. A tool that matches no key runs on
  its own, so a new or unknown tool runs on its own until an admin lists it.

- **Gates mapped onto the list.**

  | Existing gate                                            | After this PRD                                                                                                                               |
  | -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
  | Exact-call hold of built-in Hub writes (`holdWrite`)     | Held only when the tool's key resolves to Asks first                                                                                         |
  | Plugin proxy and upstream MCP gateway tools              | Held only when `mcp:<server>` or `mcp:<server>/<tool>` resolves to Asks first                                                                |
  | "Sensitive tools always ask"                             | Replaced by the list. A sensitive tool runs on its own unless listed                                                                         |
  | Gateway **Allow Auto for this server** (member toggle)   | Removed. The admin's `mcp:<server>` entry decides                                                                                            |
  | `workflow.toolPolicy` Auto and Ask values                | Replaced by the list. `off` stays as the company way to refuse a tool                                                                        |
  | Linked-write proofs                                      | The receiving Hub resolves the tool against its owner's role; Asks first issues the proof only after its person approves                     |
  | Thread move, hand-off import, recipe publish by an agent | Their tool names (`banneret_thread_move` and so on) on the list                                                                              |
  | Held call bounds                                         | Expiry from the role (2, 5, 10 or 30 minutes, default 10), or the turn's end if sooner; at most 20 waiting per thread (fixed rule)           |
  | Person's own Banneret settings rows                      | A person may make a tool ask in their own threads; never make an Asks first tool run. Always allow never applies to a listed Asks first tool |
  | Person authority                                         | Folded into device confirmation                                                                                                              |

## Wire shapes

**Role definition** (`GET /roles`, `PUT /roles/{id}`). One optional field beside `permissions`:

```json
{
  "id": "contractor",
  "name": "Contractor",
  "forOutside": false,
  "permissions": { "channels.seePublic": true },
  "safeguards": {
    "approvals": {
      "expiryMinutes": 5,
      "tools": {
        "banneret_thread_move": "ask",
        "mcp:tracker": "ask",
        "mcp:tracker/search_issues": "auto"
      }
    },
    "deviceConfirmation": true,
    "crossWorkspaceGrants": false
  }
}
```

- Every key is optional. Absent `safeguards`, absent `approvals`, an empty `tools` and absent booleans all mean
  off. `expiryMinutes` is one of `2`, `5`, `10`, `30`; absent means `10`.
- `tools` values are `"ask"` (Asks first) or `"auto"` (Runs on its own). `"auto"` is only needed to exempt one
  tool of a server listed `"ask"`.
- Keys: `^[a-z][a-z0-9_]{0,79}$` (a built-in tool), `^mcp:[a-z0-9][a-z0-9_-]{0,63}$` or
  `^mcp:[a-z0-9][a-z0-9_-]{0,63}/[A-Za-z0-9_.-]{1,128}$`. At most 256 entries.

**Member's resolved safeguards** (enrolled `GET /capabilities`, inside `workflow`). Always fully filled in by a
relay that supports it, for the caller's own role only:

```json
{
  "workflow": {
    "safeguards": {
      "approvals": {
        "expiryMinutes": 5,
        "tools": {
          "banneret_thread_move": "ask",
          "mcp:tracker": "ask",
          "mcp:tracker/search_issues": "auto"
        }
      },
      "deviceConfirmation": true,
      "crossWorkspaceGrants": false
    }
  }
}
```

A member whose role sets nothing gets
`{"approvals": {"expiryMinutes": 10, "tools": {}}, "deviceConfirmation": false, "crossWorkspaceGrants": false}`.

## Requirements: Relay

Built and testable against the relay API alone, before any Hub change.

1. **RL1. Store.** `PUT /roles/{id}` accepts the optional `safeguards` object and stores it in the role's existing
   JSON definition. No table, column or schema version changes.
2. **RL2. Validate.** A body whose `safeguards` breaks the shape above (unknown key, bad tool key, value other
   than `ask`/`auto`, expiry outside the four values, more than 256 entries) is refused with
   `400 invalid_safeguards` and nothing is stored.
3. **RL3. Read back.** `GET /roles` returns each role's `safeguards` as stored. `POST /roles/{id}/reset` restores
   the built-in definition, which has none.
4. **RL4. Who.** Only a holder of `relay.admin` can write it, through the existing role calls.
5. **RL5. Serve.** Every enrolled capabilities response carries `workflow.safeguards`, resolved for the caller's
   role and fully filled in, and never another role's values. It is signed and pinned like the rest of the
   response.
6. **RL6. Notify.** A role edit, a reset or a role assignment that changes a member's resolved safeguards changes
   `capabilitiesVersion` and the `ETag`, and sends `roles.changed` to enrolled clients.
7. **RL7. Templates.** The four role templates in the shipped template pack carry no `safeguards`.
8. **RL8. Contract.** `relay-v1/README.md` (Workflow document, Roles) and `openapi.yaml` describe both shapes;
   the conformance suite checks RL1 to RL6.

## Requirements: Hub

Testable against a relay fake that serves `workflow.safeguards`.

1. **H1. Support.** A relay that has never sent `workflow.safeguards` resolves every safeguard off. Once sent, a
   malformed value keeps the last valid one for that join and member, as feature locks do. A malformed value
   never turns on something that was off.
2. **H2. Provider.** The Hub installs one `WorkspacePolicySource`. For a target it finds the workspace (the
   workspace id, or the thread's or project's workspace from its repository identity, as the Banneret settings
   resolver does), then that workspace's relay, then the kept safeguards. Default, Personal and Solo workspaces,
   and a target with no relay, resolve off.
3. **H3. Approvals.** A tool call is held for a card only when its key resolves to `ask` (most specific key
   first). A call that resolves to `auto`, or matches no key, runs at once with no card. The gates in the table
   above follow this. Secret-scan rules are separate safety limits and still apply (Open points 2).
4. **H4. Expiry.** A held call ends at `created + expiryMinutes` of its workspace, or its turn's end if sooner.
   The agent gets a refusal and carries on; the card shows when it expires and, once expired, says why and
   offers **Dismiss**.
5. **H5. Device confirmation is per company workspace.** An unconfirmed device works with no code in Default,
   Personal and Solo workspaces. A code is asked only when the device first opens, reads or acts on a thread or
   view of a company workspace whose safeguards turn device confirmation on. Pairing itself never asks. The
   same rule covers linked machines' calls into that workspace and the `banneret device` commands.
6. **H6. Person-only changes.** With device confirmation on for a company workspace, sensitive changes to that
   workspace (the actions `personSession.ts` guards) need a confirmed person's session. Agents and the CLI get a
   plain refusal. There is no separate switch.
7. **H7. Reach across workspaces.** With it on for the caller's workspace, an agent needs a person's grant to
   reach threads in another workspace, as the grant mechanism describes today. Off: no grants are asked.
8. **H8. `hasWorkspacePolicy`** means "some joined company workspace turns at least one safeguard on for this
   owner". A machine with none shows no approval stream and no Cross-workspace access section, as today.
9. **H9. Admin screen.** Settings → Accounts, a **Safeguards** section next to **Roles**, shown only in a company
   workspace and only to a holder of `relay.admin`. A role rail (role name, member count, a short summary); per
   role the approval list, the expiry (shown once any entry asks first), and two switches. The approval list
   offers the Hub's built-in write tools and the MCP servers the Hub knows, and an **Add** action for a server or
   `server/tool` typed by name. Each change saves through `PUT /roles/{id}` at once. See the mockup.
10. **H10. Member view.** A member whose role turns something on sees one line in Settings → Banneret under the
    company workspace, for example `Your company turned on: 3 tools ask first (5 min), Device confirmation.` With
    nothing on, the line is absent. When on:
    - Approvals: a **Review** card in the composer and in **Needs you** for listed tools, with its expiry.
    - Device confirmation: opening company work from a new phone, browser or linked machine shows a six-digit
      code to confirm from a device the person already uses.
    - Reach across workspaces: an agent's request waits for **Confirm** in Settings → Environments →
      Cross-workspace access.
11. **H11. No tracking.** Cards are answered by the agent's owner on their own Hub. Decisions stay on that machine;
    the relay gets no record of who approved what or when ([UI-01](../decisions/UI-01-no-human-activity-tracking.md)).
12. **H12. Turning off.** A safeguard turned off applies on the next capabilities read. Calls already held finish
    as the map describes; saved grants and confirmed devices are kept, dormant.

## Acceptance criteria

1. Relay: an admin `PUT`s a role with the example `safeguards`; `GET /roles` returns it; a non-admin gets 403; an
   invalid key gets `400 invalid_safeguards`.
2. Relay: a member of that role reads capabilities and gets exactly the example `workflow.safeguards`; a member of
   another role gets the all-off object; editing or reassigning the role changes `capabilitiesVersion`.
3. Hub, no company joined: a write tool and an MCP tool both run with no card; pairing a phone shows no code;
   Settings shows no Safeguards section.
4. Hub, role with the example list: `banneret_thread_move` and `mcp:tracker/create_issue` show a card;
   `mcp:tracker/search_issues` and any unlisted tool run at once. An unanswered card ends after 5 minutes and
   the agent gets a refusal.
5. Hub, same member, a thread in their Personal workspace: the same calls run with no card.
6. Hub, device confirmation on: a newly paired phone uses the Personal workspace with no code, and is asked for
   a code when it opens the company workspace. An agent changing a guarded company setting is refused.
7. Hub: a relay that never sent `workflow.safeguards` resolves off; a malformed value after a valid one keeps the
   valid one.

## Map pages this folds into

[safety](../map/safety.md), [roles and permissions](../map/roles-and-permissions.md),
[machines and environments](../map/machines-and-environments.md), [orchestrators](../map/orchestrators.md),
[relay data and configuration](../map/relay-data-and-config.md), [glossary](../glossary.md) (**safeguards**);
relay contract `relay-v1/README.md` (Workflow document, Roles).

## Agent decisions

- Agent decision, pending review: any Hub tool name can be a built-in key, so tools inherited from T3 Code (such
  as `t3_mcp_server_update`) can ask first.
- Agent decision, pending review: a listed MCP server matches by name or by an address that name has had on the
  member's machine.
- Agent decision, pending review: a company server is keyed `mcp:<id>`; the name threads run it by, `co-<id>`,
  matches too.
- Agent decision, pending review: the `co-` prefix is the company's. A member's own server under it does not
  match `mcp:<id>` by name (at the company server's address it still asks), and a new plugin cannot take it.
- Agent decision, pending review: on a machine that joined a company, T3's MCP settings take no new server under
  `co-`. A join that is approved, set up or being replaced counts, and so does a join file that cannot be read.
  A machine in no company saves any name, as upstream does.
- Agent decision, pending review: a `co-` server saved earlier stays editable, and a thread that has the
  company's server of that name leaves the member's out.
- Agent decision, pending review: a thread also leaves out a member's server that goes to a company server's
  address under another name (same scheme, host, port and path), and its tool list does not show what it leaves
  out, switched on or not. T3's MCP settings still list it.
- Agent decision, pending review: a server name in a key follows the relay's key shape (up to 64 characters), not
  T3's 48-character server-name rule, because a company source id may be longer.
- Agent decision, pending review: a check that cannot name a workspace applies every safeguard any joined company
  turns on.
- Agent decision, pending review: **Can't be enforced** is judged by the admin's own machine, not each member's.
- Agent decision, pending review: no separate feature flag; nothing changes until a company role turns a
  safeguard on.
- Agent decision, pending review: a call holding a masked secret asks only where the role lists something.
- Agent decision, pending review: a role-forced 'ask' safeguard still shows its approval card in Full access (the
  mode covers the agent's own permission prompts; safeguards are company approval cards for named tools).
- Agent decision, pending review: while a role asks for device confirmation, an unconfirmed device is closed by
  default. A call that names nothing is answered only for a listed set that carries no company data, so
  machine-wide views (scheduled tasks, workflows, diagnostics) wait for confirmation too.
- Agent decision, pending review: a linked machine needs confirmation even for a company thread it started
  itself or was granted.
- Agent decision, pending review: Sharing & access has no field to type a code, so the member's prompt says to
  confirm this device there from a device already in use, and shows the code only while a terminal is asking
  for it.
- Agent decision, pending review: an empty company workspace on an unconfirmed device shows that same prompt on
  the home screen in place of **Add project**, and its title in the sidebar's empty line (H5 counts opening a view
  of a company workspace). It asks about the primary machine when that one requires confirmation, else the first
  connected machine that does.
- Agent decision, pending review: a thread refused for lack of confirmation asks again every 5 seconds while it
  is open. Other permission refusals still wait for a new connection.

## Open points

| #   | Question                                                                                                       | Agent's default                                                                               |
| --- | -------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| 1   | An MCP server is matched by the name the Hub lists it under; two members may name the same server differently. | Match by name. Company servers served through the relay's gateway have one name for everyone. |
| 2   | A call whose arguments held a masked secret asks today whatever the rows say.                                  | Keep that as a safety limit outside the list.                                                 |
