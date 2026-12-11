# PRD-POOL: Company setting to require a sandbox for every session

## Status

Approved PRD · 2026-12-01. Built (#353, #357): R1 to R3 and all three acceptance criteria, off unless the relay's
config turns it on. R3 and acceptance 3 are a relay's config check; the fake relay is the reference, and a company
relay needs the same one.

Limit: a task that a plugin source owns has no sandbox claim, so while the setting is on nobody can take one.

## Current behaviour

With the setting absent or off, a sandbox is used on request only. Take offers "A new sandbox" as one choice, and
agents offer it when `banneret_sandbox_request` is available. With it on:

- Take offers only a new sandbox, or says that booking is unavailable [apps/web/src/banneret/LeaseControls.tsx].
- The start, route and move task prompts offer only sandboxes [apps/server/src/banneret/agents/startTask.ts].
- A claim, a takeover, finishing a claim and accepting a hand-off need the task's running booking on this machine
  [apps/server/src/banneret/lease/SandboxAdmission.ts].
- A relay does not accept the setting without an enabled Pool and a sandbox image
  [docs/banneret/relay-v1/README.md; packages/banneret-relay-fake/src/fake.test.ts].

## Requirements

- R1. A company setting `pool.sandboxes.required` (`off` | `on`). Absent means `off`; the shipped default template does not turn it on.
- R2. When `on`, Take and the start-task flow offer only sandbox targets, and a claim from a non-sandbox machine is refused with a plain message.
- R3. When `on` and the Pool is off or has no images, the setting is refused at config load.

## Acceptance criteria

1. With the default, Take offers this machine, other machines and a new sandbox, as today.
2. With `on`, `banneret_lease_take` without `sandboxId` returns an error naming the setting.
3. A relay config with `required: on` and `pool.enabled: false` fails to start with a clear message.

## Mechanism vs default

Mechanism: the setting and its checks. The mechanism holds no value; absent means no sandbox is required. The shipped default template leaves it off.

## Out of scope

Dev Containers on each laptop. Sandboxes on a personal machine are in [PRD-POOL-sandbox-sign-ins](PRD-POOL-sandbox-sign-ins.md#sandboxes-on-personal-machines); a booking there counts for this setting (P9).

## Open points

None.

## Folds into

[map/pool-and-shared-machines.md](../map/pool-and-shared-machines.md); [tasks-and-leases](../map/tasks-and-leases.md) for the claim check.

## Sources

See the code citations above.
