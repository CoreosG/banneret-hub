# Default company template pack

[workflow.json](workflow.json) supplies the neutral workflow values. `board.columns` lists placement rules in
first-match order. Any condition in a row can match. `board.columnOrder` sets the display order independently.
`needs.classes` assigns item kinds to classes, with `needs.defaultClass` for unlisted kinds. The pool queue rules
in `pool.sandboxes` are defaults for an enabled pool. The default review rule refuses a reviewer whose owner
opened the change request or holds its task. New-person approval requires `enrolment.approve` and the default
wait is seven days. The pack leaves `chat.agents.wakeDefault` absent so waking can stay with the agent's owner.

[relay-defaults.json](relay-defaults.json) is a relay configuration fragment. It selects the built-in GitHub
adapters for tasks, changes, identity and repository access. Chat, health, the pool and outside access stay off.
The intended owners of chat and health are built-in. The fragment leaves those owner keys absent because the
reference relay rejects built-in chat ownership with chat disabled and built-in health ownership with an empty
health source list. The empty `teamFeatures` list leaves presence, status, sharing and meeting links off.
Usage sharing and its display stay off. Memory copies and built-in memory mode remain personal opt-ins.
The fragment sets `stuckFoldSeconds` to 604800 (seven days). Set a different number of seconds to change
when Today folds older stuck items, or remove the key from the relay configuration to leave every item visible.

The [default host template](../relay-v1/examples/pool-config.json) offers workspaces and enables
sandbox holder and queue IDs in the relay payload. The Pool page shows counts. Substitute
[pool-host-sandboxes-only.json](pool-host-sandboxes-only.json) for the host entry to offer only sandboxes and
omit those IDs from the payload. The corresponding switches must also be on in the host file.
Use [pool-runner-sign-ins.json](pool-runner-sign-ins.json) as the sandbox runner's default
`sign_ins` map when configuring the host.

`sandboxHandoff` in the workflow file holds the sentences the Hub sends with each step of a sandbox booking,
and warns of the end 120 seconds ahead. Replace the sentences with your own, or leave the section out to send the
booking receipt alone. See [Sandbox hand-off](../relay-v1/README.md#sandbox-hand-off).

The Hub's existing [shipped skills](../../../apps/server/src/banneret/skills/defaults) and
[agent instructions](../../../apps/server/src/banneret/agents/join.ts) stay in their runtime sources. The
[role templates](../../../packages/banneret-relay-fake/src/roles.ts) show the four built-in roles and their grants.

Supply your organisation, repository scope, boards, branches and other local values in private configuration.
The reference relay takes the relay settings through its own configuration. Loading and applying the full
workflow template is relay-side work. The Hub reads release reasons and the optional draft pause label from
the workflow document the relay publishes. See the [relay map](../../hub/map/relay.md#capabilities).
