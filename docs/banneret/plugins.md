# Write a Banneret plugin

Run your provider as its own MCP server and distribute a JSON manifest with it. You can use any language. The TypeScript workspace package `@t3tools/banneret-plugin-kit` exports Zod schemas for the manifest and the published tool contracts, inferred input and output types, and an in-process test client.

To describe a coding agent rather than add tools, see [provider profiles](provider-profiles.md) (experimental).

Start with the [Banneret plugin template](https://github.com/CoreosG/banneret-plugin-template) for a runnable TypeScript server with task, skills and memory providers and a conformance check.

Plugins that others publish are in the [community plugin list](plugins/community.md). The same page says how to add yours.

## Try a plugin in Solo

1. Open **Manage workspaces**, choose a personal workspace or **Default**, and select **Plugins**. Open **Find a plugin** for the community list and starter project. The list in the app comes from the installed build. Publisher links open outside Banneret.
2. Paste the provider’s MCP endpoint into **Plugin link**. By default the Hub looks for `plugin.json` beside the endpoint. If the provider publishes it elsewhere, open **Custom manifest** and enter the raw manifest URL.
3. Select **Review plugin**. Check the server address, declared features, sign-in method and any custom manifest address. The provider supplies these details. Previewing does not install the plugin.
4. Enter a token if required, then select **Install plugin**. If the provider changes the reviewed details, review them again. **Back to link** returns to the form without installing.

To try the unmodified starter, run it locally and use `http://127.0.0.1:8787/mcp` with the [starter manifest](https://raw.githubusercontent.com/CoreosG/banneret-plugin-template/main/plugin.json). Use `demo-alice` as the token for that local example.

The Hub refuses a manifest without [`contractVersion`](plugin-contract-versions.md). If the starter manifest has none, serve a copy with `"contractVersion": 1` added and enter its URL in **Manifest URL**.

Start a Claude or Codex chat in a project assigned to the workspace. Use task tools directly in chat. A memory plugin takes ownership of memory there. The plugin's skills tools also offer the provider's local skills, with the plugin's version taking precedence on duplicate names. Select **Remove** in the same workspace to restore the default for new chats.

The Solo machine keeps credentials in its user's Hub secret store. The manifest request is anonymous. The Hub attaches the credential when contacting the configured MCP endpoint. Use HTTPS for network servers or HTTP on loopback for local development.

To use a plugin for unassigned projects, choose **Default** in **Manage workspaces**.
Default and each named Solo workspace keep separate registrations. Removing one leaves the others
alone. Registration is local to the machine.

## Company integrations

Joining a company retrieves the references the relay authorizes for that member. Open **Manage
workspaces**, choose the company, and select **Plugins** to see the links, tools and health observers. An HTTPS view opens only when you choose
it. An observer runs on company infrastructure and sends health events to the relay. Neither part
needs a local installation or MCP sign-in. See [the four modes](relay-v1/examples/capabilities-workspace-plugins.json).

A company can keep its existing search and add a library tool. Declare an empty `provides` list and
the exact tool names in the company manifest and associated MCP reference. Use the kit's
`--company` check. The relay reviews the manifest and sends a source reference to members. Only
`owners` chooses where a capability goes. Removing a managed owner also requires changing its route.

External chat opens the provider's conversation. Only explicitly offered operations are available.
Native asks, wake, hand-offs and reviews are unavailable there. External task providers own their
claims and must confirm the result. GitHub Project conversion and status retries stay with GitHub.
If a provider is unavailable, reconnect or sign in before retrying the original operation.

## Thread tool access

Open **Tool access** in a thread to set the Banneret toolkit and each available plugin to None, Read, or Read + write. A source starts at Read + write. Changes stay on this machine and apply on the next call, including during a turn. Existing workspace and relay permissions still apply. Shell and file tools follow the CLI permission mode.

| Session state | Event                                                 | What the agent can do                                                                                          |
| ------------- | ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Parked        | The Hub issues a session or the last active turn ends | List the tools allowed by the saved levels. Calls receive a parked message.                                    |
| Active        | A turn starts                                         | List and call tools within the saved levels. Overlapping turns keep the thread active until the last one ends. |
| Revoked       | The provider session ends or the Hub restarts         | The credential expires. The next session uses the levels already saved for the thread.                         |

## Decide a write

A write through a plugin endpoint or the built-in Banneret toolkit appears in the thread and in **Needs you**, which lists the calls held on every connected machine you can decide on, with a link to each thread. While one waits, the sidebar shows **Needs you** with its count, also in Default and Solo workspaces. Deciding in either place clears both. Check the tool and arguments. **Approve once** runs that stored call. **Always allow** also saves a rule for that tool, thread and source. Destructive tools and turns started by another agent require a decision each time. **Deny** refuses the call and sends your reason, if you give one, to the agent. A tool row set to **Auto** in the thread's Banneret settings runs without a card; plugin tools offer only Ask and Off. The first decision records the client that made it.

| State on disk | Event                                 | Result                                                                      |
| ------------- | ------------------------------------- | --------------------------------------------------------------------------- |
| New call      | Write access and no applicable rule   | Pending. The Hub saves the arguments and their hash.                        |
| New call      | Matching refusal or always-allow rule | Return the earlier refusal reason, or run the permitted call.               |
| Pending       | Approve once or always                | Running. The Hub checks the turn, source and current grant before dispatch. |
| Pending       | Deny                                  | Refused. Identical retries in the thread receive the saved reason.          |
| Pending       | Turn ends or the call is 24 hours old | Expired.                                                                    |
| Pending       | Hub restarts                          | Keep the call and its deadline.                                             |
| Running       | Dispatch returns                      | Ran or failed.                                                              |
| Running       | Hub restarts                          | Unknown. The call may have run. The Hub leaves it there.                    |

The live MCP connection receives the result while connected. The thread retains the recorded outcome after a disconnect.

## Declare what you provide

For example, a tracker behind a gateway could ship this manifest:

```json
{
  "contractVersion": 1,
  "source": "tracker",
  "description": "Work tracker",
  "capabilities": ["tasks"],
  "auth": "per-user-token",
  "toolPrefix": "tracker_",
  "atomicClaim": true
}
```

A Solo install accepts manifests for `tasks`, `skills`, `memory`, `chat`, `search` and `health`. The kit
also defines `changes`, `identity` and `repoAccess` for company sources. It publishes tool contracts
for tasks, skills, memory, search and those three company capabilities.

For a company workspace, the relay publishes `owners` and `sources` in the joined capabilities
response. An entry such as `{ "owner": "external", "source": "tracker", "leases": "provider" }` for
`owners.tasks` hands the task tools and leases to the matching source. A source entry names its
`id`, `title`, `url`, optional `prefix`, `provides` and `auth`. The Hub exposes the source in Claude and Codex
sessions. It hides tools for capabilities owned elsewhere and hides the built-in tools for externally
owned capabilities. The relay includes the source check with each published entry.

The reference relay accepts external owners for tasks, skills, memory, chat, search, health and changes.
With an external tasks or changes adapter, the relay reads through the source's configured service
reader. External chat and health ownership suppress the relay's built-in views. The kit defines no
chat or health tools. The reference relay requires built-in identity and repository access. A compatible
relay can advertise external owners for those capabilities to the Hub. Its identity tools cover
directory operations.

Set `contractVersion` to the [plugin contract version](plugin-contract-versions.md) you wrote against. Use a stable source ID of 1 to 64 ASCII letters, digits, underscores or hyphens. Supply a description, at least one capability, and one auth model. With `per-user-token`, the transport authenticates each user's credential and the provider enforces their tracker permissions. With `service`, the transport authenticates the installation. Bind the acting user, workspace, project and chat from trusted session context when the operation depends on them. Refuse calls when the required context is unavailable. Keep credentials outside the manifest and tool arguments.

## Setup translation

A setup translation adapter helps Agent setup sync carry an item that has no built-in mapping. It is a process
on the person's machine, not an MCP server, and its manifest declares that one capability:

```json
{
  "source": "example-adapter",
  "description": "Example setup adapter",
  "capabilities": ["setupTranslation"],
  "contractVersion": 1,
  "setupTranslation": {
    "provider": "codex",
    "providerVersions": ["1.2.3"],
    "items": ["prompt", "skill"],
    "port": 4123
  }
}
```

`provider` is the target. `items` lists what you map, from `skill`, `prompt`, `server` and `hook`. This
machine accepts `contractVersion` 1. The person saves the manifest as
`<stateDir>/banneret/setup-adapters/<provider>.json` and chooses **Adapter or paste → Try local adapter** on an item.

For a provider other than `claudeCode`, `codex` and `cursor`, also declare where it keeps its setup:

```json
"paths": {
  "personal": { "skills": ".example/skills", "prompts": ".example/commands" },
  "project": { "prompts": ".example/commands" }
}
```

Each folder is relative to the home folder (`personal`) or the project (`project`), starts with a dot folder
and has two to four parts. `.agents`, `.banneret`, `.claude`, `.codex`, `.cursor`, `.git` and `.t3` are
refused. Such a provider receives skills (`<skills>/<name>/SKILL.md`) and commands (`<prompts>/<name>.md`)
only. The Hub offers each one while the provider has no file by that name.

The Hub calls `POST /translate` on `127.0.0.1` with `{contractVersion, provider, providerVersion, scope, item,
source}`. `providerVersion` is `null` for a provider the Hub does not run, so check it yourself. `source` is
already stripped of secrets and no file path is sent. Answer within 3 seconds, under
64 KiB, with `{"proposal": {...}}` or `{"refusal": "reason"}`. A proposal is `{text}` for a prompt or skill,
`{event, command}` for a hook, `{url}` or `{command, args}` for a server. The person reviews it before
anything is written. The adapter gets no file access.

## Serve MCP calls

Advertise every tool for each capability you provide through `tools/list`. Names below are literal. A gateway can prepend the manifest's optional `toolPrefix` verbatim, including any desired separator. For example, the tracker above exposes `tracker_tasks_read`. Prefixes apply only to tool names.

Accept the input object as `tools/call` arguments. Return the output object in MCP `structuredContent`. Use an MCP tool error for failed operations such as an unknown task or insufficient access. Expected claim conflicts and releases by a non-holder have explicit results below.

Both sides ignore unknown fields, including fields in nested objects. Validate required fields and known values, and apply only recognized inputs. When generating input JSON Schema from Zod, use `z.toJSONSchema(schema, { io: "input" })` so additional fields remain acceptable. Independently released plugins can then add optional information without coordinating upgrades. Relay-v1 takes the opposite approach and rejects unknown fields in closed payloads to detect defects at its versioned boundary.

## Sign people in to a company source

A company that runs your server as a [relay source](relay-v1/README.md#capability-owners-and-plugin-sources)
chooses how people sign in. Each person signs in from their own Hub, and the Hub sends their token straight to
your server. See [what a person sees](agents.md#signing-in-to-a-company-server).

- **`oauth`** follows MCP authorization. Answer 401 to a request without a token, with
  `WWW-Authenticate: Bearer resource_metadata="…"`. Serve protected-resource metadata and authorization-server
  metadata. Support dynamic client registration, the authorization code grant with PKCE (`S256`), and a
  `http://127.0.0.1:<port>/…` redirect address. Give a refresh token if the sign-in should outlast the access
  token. The Hub cannot yet use a client ID that you register for it in advance.
- **`bearer_per_person`** takes a token the person creates. Say where in `auth.help`. The Hub checks it with one
  `initialize` request, which must answer 401 or 403 for a bad token.
- **`bearer_per_person` with `issuer: relay`** takes a token the company relay issues, so nobody pastes
  anything. Check each token with the relay's
  [introspect route](relay-v1/README.md#relay-issued-source-tokens): answer 401 to a missing or inactive token,
  refuse the request when the relay does not answer, and cache an `active: true` answer for at most 60 seconds.
  Enforce this only after people have updated their Hubs.
- **`none`** means your network already knows who is calling. An agent's shell is on that network too, so in
  Full access it can call your server without the Hub's tool levels and approvals. If those must hold, use
  `oauth` or `bearer_per_person`: the Hub keeps the token and never gives it to an agent.

Answer 401 when a token no longer works. The Hub then asks the person to sign in again. It does not retry,
except with a relay-issued token: it gets one new token and sends the request once more. The Hub never asks for
the `memory.person` scope for a thread's calls.

## Tasks

| Tool                | Arguments                                                  | Successful output                      |
| ------------------- | ---------------------------------------------------------- | -------------------------------------- |
| `tasks_list_boards` | `{}`                                                       | `{boards: [{id, title}]}`              |
| `tasks_list_tasks`  | `{boardId}`                                                | `{tasks: [BoardCard]}`                 |
| `tasks_read`        | `{taskId}`                                                 | One `TaskRead` object                  |
| `tasks_claim`       | `{taskId, idempotencyKey?, machineLabel?}`                 | `{status: "claimed" \| "conflict"}`    |
| `tasks_release`     | `{taskId, reason, freeToContinue, note?, idempotencyKey?}` | `{status: "released" \| "not_holder"}` |

`tasks_release_delegated` is optional: see [Release someone else's claim](#release-someone-elses-claim).

Keep task IDs stable across boards. Map tracker records to the relay's board card fields and return the card directly on read, with optional preview and sign-off. A task's `ref` always carries its `host`, even for a tracker with one fixed address. The kit validates both shapes. See the [annotated schemas](relay-v1/openapi.yaml) and [worked task read](relay-v1/examples/task.json).

The Hub also calls `tasks_claim` and `tasks_release` when a person presses Take or Release. An `other` release then also carries `reasonText`, and the same words start the `note`. To match a task to the relay's board, `tasks_read` and `tasks_list_tasks` must return the same `ref` the board shows.

Claim for the authenticated actor. When a call creates a lease, return its `idempotencyKey` in
`lease.claim` on `tasks_read` for as long as that claim stands. If the call includes `machineLabel`,
return it in `lease.machineLabel` so another machine can identify where the task was taken. A repeat by
the holder may answer `claimed`, but keeps the original claim identity and machine label. A competing
holder gets a conflict. The Hub dispatches only after it verifies that the current claim matches its
winning operation. A release or reassignment ends that identity.

`tasks_release` is the holder's own release. Release of another person's built-in tracker lease follows
the relay's existing permission rules.

The reason is a token: a lower-case letter, then up to 31 lower-case letters, digits or `_`. Accept any token, because the company's list lives in the relay's workflow document (`release.reasons`) and can change; the Hub sends only a listed reason or `other`. Without a company list the Hub's reasons are `done`, `blocked`, `handing_over`, `out_of_usage`, `wrong_approach`, `duplicate` and `deprioritised`. To check your server with a company's list, pass its workflow document to the checker with `--workflow FILE`. The file may also be a saved capabilities response, which carries the document as `workflow`. For example, release with `{"taskId":"T42","reason":"handing_over","freeToContinue":true,"note":"Tests pass. Next: review the diff."}`.

### Release someone else's claim

Offer this only if your server can decide who may do it. Without it, only the holder can release.

| Tool                      | Arguments                                                                   | Successful output                                      |
| ------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------ |
| `tasks_release_delegated` | `{taskId, claim, holderId, reason, freeToContinue, note?, idempotencyKey?}` | `{status: "released" \| "claim_changed" \| "refused"}` |

- **Advertise it.** List the tool, and return `lease.releaseAllowed: true` on `tasks_read` to a caller who
  may release that claim. Such a lease needs `lease.claim` and `lease.holder.id`.
- **Name one claim.** `claim` and `holderId` are the values the caller read. Release only if both match the
  current lease, in one step with the release itself. Otherwise answer `claim_changed` and change nothing.
  Each new claim needs a new `claim` value, also when the same person claims again.
- **Authorize the caller.** The call carries the acting person's own sign-in. Check on every call that this
  person may release the claim, whatever you answered on `tasks_read`, and answer `refused` if not.
- **Repeats.** A repeated `idempotencyKey` returns its first result and ends no newer claim.
- Record the acting person as `lastRelease.by`.

The Hub offers the action only when your server lists the tool, answers `releaseAllowed: true`, and the
relay grants the person `leases.releaseOthers`. It is a person's action: agents never see the tool.

### Take over a task

With the board's `lease_takeover` capability, a task source that owns claims can opt in by
returning `lease.takeoverAllowed: true` to an eligible caller. The person must be able to take
the task. The source handles `tasks_takeover` with `taskId` and `idempotencyKey` and returns
`{ "status": "pending" }` or `{ "status": "refused" }`. Read back a pending notice as
`lease.takeover: { "by": "<login>", "deadline": "<timestamp>" }`. The source owns the deadline,
objections and transfer for its tasks and must apply the relay's effective rules. The Hub uses
the person's source sign-in for this call.

### Repeated claims and releases

`tasks_claim` and `tasks_release` take an optional `idempotencyKey`, a string of 1 to 128 characters. A caller
may leave it out, and each such call is a new one. The Hub sends it with Take and Release, so it can retry after
a lost answer. A server treats a repeat with the same key as the same call: it returns the same result and
changes nothing. A repeated claim makes no second claim, even if the task was released in between. A repeated
release answers `released` again, releases nothing newer and does not rewrite the release record.

- A key belongs to the authenticated caller and the tool. The same key from another person, or on the other
  tool, is a different call.
- Remember each successful output for at least 10 minutes. The Hub reuses a key for up to 10 minutes. Keep keys
  where you keep claims, so every instance of your server sees them.
- A caller uses a new key for any other call. The contract does not say what happens if a key comes back with
  other arguments. Answering with a tool error is a safe choice.

| Key state | Event                               | Next state                                           |
| --------- | ----------------------------------- | ---------------------------------------------------- |
| Unknown   | A call with this key                | Running                                              |
| Running   | The same key again                  | Running. The repeat waits and gets the first result  |
| Running   | The first call returns a status     | Answered                                             |
| Running   | The first call ends in a tool error | Unknown. A repeat runs again                         |
| Answered  | The same key again                  | Answered. Return the saved result and change nothing |
| Answered  | At least 10 minutes have passed     | May become Unknown                                   |

Every task provider must set `atomicClaim`. Set it to true only when the backing store can guarantee one winner across simultaneous competing claims. If your tracker uses a read followed by a separate write, declare false so clients can account for that race. When a person adds your plugin to a Solo workspace, the Hub shows them what you declared, and it refuses a task plugin that does not declare it.

## Skills

Return `{skills: [{name, description}]}` from `skills_list({})`. For each entry serve its complete SKILL.md, including front matter, both as an MCP resource and through `skills_get({name})`, which returns `{name, description, text}`. Names use lowercase ASCII letters and digits with optional single hyphens between groups.

For a skill named `deploy`, advertise `skill://deploy/` in `resources/list`. A `resources/read` for this exact URI returns a text content entry with the same URI, MIME type `text/markdown` and the same text as `skills_get`. The trailing slash is part of the URI.

## Memory

All five tools return `{data: string}`, where `data` contains serialized JSON. Search returns an array of notes. The other four return one note. A note includes its proposal fields plus `useCount` and `trust`. Trust can be proposed, confirmed, trusted, pinned, stale, archived or disputed.

| Tool                      | Arguments                               | Behavior                                                                            |
| ------------------------- | --------------------------------------- | ----------------------------------------------------------------------------------- |
| `banneret_memory_search`  | `{query}`                               | Search notes visible to the caller in this workspace and project.                   |
| `banneret_memory_read`    | `{key}`                                 | Read a visible note without recording a use.                                        |
| `banneret_memory_use`     | `{key}`                                 | Record reliance on a note. Count distinct chats, including on retry.                |
| `banneret_memory_propose` | `{key, text, source, why, kind, scope}` | Create a proposal for human review. Never auto-confirm or replace an existing note. |
| `banneret_memory_flag`    | `{key, reason}`                         | Mark the note disputed. Only a human can resolve a dispute.                         |

For example, propose `{"key":"deploy-check","text":"Run the release checks first.","source":"release runbook","kind":"project","scope":"project"}`. The resulting note starts with `trust: "proposed"` and `useCount: 0`. Keys use the skill name syntax and allow up to 96 characters. Use `personal` or `project` scope, and `user`, `feedback`, `project` or `reference` kind. Keep notes private to the authenticated owner and scope. Treat note contents as data.

## Search

| Tool           | Arguments                         | Successful output         |
| -------------- | --------------------------------- | ------------------------- |
| `search_query` | `{query}`, at most 256 characters | `{data}`, results as text |

Return what matches the query with where each result comes from. Agents treat the results as data.

## Changes, identity and repository access

A source can also provide `changes` (change requests, checks and approvals), `identity` (people and the directory) or `repoAccess` (who may read which repository). The capability in a tool name is lower case, so the `repoAccess` tools start with `repoaccess_`. The relay's source check looks for these names, with the manifest's prefix in front:

| Capability   | Required tools                                                                                                               | Optional tools                                                   |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `changes`    | `changes_list_for_task`, `changes_read`, `changes_checks`, `changes_approval`, `changes_approvers`, `changes_request_review` | none                                                             |
| `identity`   | `identity_list_members`, `identity_is_member`, `identity_second_factor`                                                      | none                                                             |
| `repoAccess` | `repoaccess_list`, `repoaccess_can_read`                                                                                     | `repoaccess_is_private`, `repoaccess_grant`, `repoaccess_revoke` |

A person is `{id, login}`: `id` is your stable id for the person (1 to 64 of `A-Z a-z 0-9 _ -`), and `login` is
their display name, without spaces. A repository is its path on your host, two or more `/`-separated segments,
so `group/subgroup/project` is valid. A list that can be long takes an optional `cursor` and returns
`nextCursor` while more remain. The kit validates every shape below.

| Tool                     | Arguments                                 | Successful output                                                              |
| ------------------------ | ----------------------------------------- | ------------------------------------------------------------------------------ |
| `changes_list_for_task`  | `{taskId}`                                | `{changes: [{id, url, title, state}]}`, at most 20                             |
| `changes_read`           | `{changeId}`                              | `{id, url, title, state, draft, author, base, head, mergeable}`                |
| `changes_checks`         | `{changeId}`                              | `{state}`, the check state of the head                                         |
| `changes_approval`       | `{changeId}`                              | `{approvals}`: the relay's `PrApprovals`, or null when you cannot measure them |
| `changes_approvers`      | `{changeId}`                              | `{approvers: [person]}`, who may approve                                       |
| `changes_request_review` | `{changeId, personId, idempotencyKey?}`   | `{status: "requested" \| "not_eligible"}`                                      |
| `identity_list_members`  | `{cursor?}`                               | `{members: [person], nextCursor?}`                                             |
| `identity_is_member`     | `{personId}`                              | `{member: boolean}`                                                            |
| `identity_second_factor` | `{personId}`                              | `{enabled}`: true, false, or null when you cannot say                          |
| `repoaccess_list`        | `{cursor?}`                               | `{repositories: [{path, url}], nextCursor?}`                                   |
| `repoaccess_can_read`    | `{personId, repository}`                  | `{canRead: boolean}`                                                           |
| `repoaccess_is_private`  | `{url}`                                   | `{private}`: true, false, or null when you cannot say                          |
| `repoaccess_grant`       | `{personId, repository, idempotencyKey?}` | `{status: "granted"}`                                                          |
| `repoaccess_revoke`      | `{personId, repository, idempotencyKey?}` | `{status: "revoked"}`                                                          |

`state` values are lower-case tokens such as `open`, `merged` or `closed` for a change request and `passing`,
`failing` or `pending` for checks. `author` and `mergeable` are null when you cannot say. Offer
`repoaccess_grant` and `repoaccess_revoke` only if your host can grant outside access; leave them out otherwise.
A refused grant or revoke is a tool error. An `idempotencyKey` works as it does for tasks.

The Hub calls one of these itself. Before it copies a person's memory to a Git remote that is not on GitHub, it
asks the `repoAccess` owner's `repoaccess_is_private` with the HTTPS or SSH address, without a user name in an
HTTPS one. Answer `true` only for a repository outsiders cannot read, `false` for one they can, and `null` for
one that is not yours. On `null`, an error or no such tool, the person is asked to confirm.

The Hub has no tools of its own for these capabilities. When your source owns one, a person's agents reach your
tools through the `co-<source>` server, which the agent's join page names, and the Hub hides them when the
capability is owned elsewhere.

The Hub reads the capability in a tool name without regard to case, and calls each tool by the exact name you
list. If your source lacks a required tool of a capability it owns, the Hub hides that capability's tools and
keeps the rest of your source. `changes_request_review`, `repoaccess_grant` and `repoaccess_revoke` are writes,
like `tasks_claim` and `tasks_release`: they need write access and the person's approval whatever their
annotations say.

## Test your server

From the Hub checkout run `pnpm --filter @t3tools/banneret-plugin-kit test`. The reference skills provider in [the kit tests](../../packages/banneret-plugin-kit/src/index.test.ts) exercises gateway naming, tool results, resource reads and errors.

To test your own server, connect an MCP client over your transport. Pass its tool and resource operations to the fake Hub. For example, with a connected client named `mcp`:

```ts
import { fakeHub } from "@t3tools/banneret-plugin-kit";

const hub = fakeHub(
  {
    contractVersion: 1,
    source: "playbooks",
    description: "Team playbooks",
    capabilities: ["skills"],
    auth: "service",
  },
  {
    callTool: (name, args) => mcp.callTool({ name, arguments: args }),
    readResource: (uri) => mcp.readResource({ uri }),
  },
);
const { skills } = await hub.call("skills_list", {});
for (const { name } of skills) {
  const { text } = await hub.call("skills_get", { name });
  if ((await hub.readSkill(name)) !== text) throw new Error(name);
}
```

Check discovery separately with your MCP client. For tasks, exercise competing actors, retry a claim, repeat a claim and a release with the same `idempotencyKey`, and verify that only the holder can release. For memory, repeat a use in one chat, propose a note, and flag it. Verify the stored trust and use count after each call.

## Test your plugin

Download `banneret-plugin-check.mjs` from the [fork releases](https://github.com/CoreosG/banneret-hub/releases). Run it with Node.js 22.18 or newer and your manifest. The file includes its dependencies and talks directly to your MCP server.

```sh
node banneret-plugin-check.mjs --manifest plugin.json -- node server.mjs
node banneret-plugin-check.mjs --manifest plugin.json --url https://example.org/mcp --json
```

Use a disposable workspace. For skills, seed at least one entry. The checker compares discovery, tool output, resource text and SKILL.md metadata. For memory it creates a unique project proposal, searches and uses it twice in the same chat, then flags it. The disputed test note remains for inspection.

For tasks, seed an unclaimed task visible to two distinct actors and pass its ID with `--task-id T42`. Set `BANNERET_CHECK_TOKEN` and `BANNERET_CHECK_PEER_TOKEN` to their credentials. HTTP uses bearer authentication. For stdio the checker starts one process per actor with its credential in `PLUGIN_TOKEN`. Both processes must share the same test store. If your server needs additional environment configuration, launch it through a wrapper. The checker exercises discovery, reads, tool errors, holder retries, repeated idempotency keys and release permissions. It repeats keys one call after another, so test a repeat that arrives during the first call yourself. It sends concurrent claims when the manifest declares atomic claims.

If your server lists `tasks_release_delegated`, the first actor (`BANNERET_CHECK_TOKEN`) must be allowed to release the second actor's claim. The checker tries a wrong claim and holder, an earlier claim after the holder claimed again, and a repeated key after a newer claim. If the second actor may not release the first one's claim, it checks that refusal too.

For changes, pass `--task-id` for a task with an open change request that has at least one eligible approver. The checker matches `changes_read` to the list, expects a tool error for an unknown `changeId`, asks the approver for a review twice with one `idempotencyKey`, and expects `not_eligible` or a tool error for a reviewer who may not approve. The review request is real.

For identity, seed at least one member. The checker follows every page, expects `member: true` for a listed person and `member: false` for an unknown id, and reads that person's second factor.

For repository access, pass `--person-id` for a person who cannot read the first listed repository. If your server lists both `repoaccess_grant` and `repoaccess_revoke`, the checker grants that person access, revokes it and repeats the grant with its first `idempotencyKey`, which must grant nothing. If it lists `repoaccess_is_private`, the checker asks about the first listed repository, and expects `private: null` for an address on a host that cannot be yours. Optional tools may be absent.

A failing check prints a hint and exits with status 1. Use `--json` for a report with a `passed` boolean and individual check statuses. Capabilities without behaviour cases show as skipped. A pass requires at least one tested provider contract.
