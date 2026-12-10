# PRD-POOL: Sandbox release follows configured release reasons

## Status

Approved PRD · 2026-12-01. Built. The behaviour is in [map/pool-and-shared-machines.md](../map/pool-and-shared-machines.md), "Interactions".

- Agent decision, pending review: a sandbox claim is released with a note and any release reason, and "free to continue" follows the reason's default or the caller's choice, because the shipped `done` reason defaults it off.
- Agent decision, pending review: the template is the workflow key `sandboxHandoff {expiryNoticeSeconds, procedure}`, with one sentence per booking step; the default template pack's `workflow.json` sets it.

The external relay has to serve `workflow.sandboxHandoff`. Until it does, its companies get booking receipts with no procedure text and no near-expiry notice.

## Current behaviour

- Releasing a sandbox claim requires a note, reason `handing_over` or `out_of_usage`, and "free to continue" on. A finished task cannot be released with `done` [apps/server/src/banneret/agents/handlers.ts:947-958].
- The sandbox procedure is fixed sentences in code: the start-task prompt, the booking notices and the near-expiry threshold of 2 minutes [apps/server/src/banneret/agents/startTask.ts:3-4] [apps/server/src/banneret/agents/SandboxHandoff.ts:70-97] [apps/server/src/banneret/Orchestrator.ts:244-245].

## Requirements

- R1. Keep the booking mechanism: the Hub tells the requesting thread when a task's booking changes state.
- R2. A sandbox claim may be released with any configured release reason whose default is "free to continue", including `done`.
- R3. The procedure sentences move to the company template pack. The product sends the booking receipt and its state only.
- R4. The near-expiry notice time is a setting. The mechanism holds no value; the shipped default template sets 2 minutes.

## Acceptance criteria

1. Releasing a sandbox claim with `done` and a note succeeds.
2. A company that removes the template pack still gets state notices with the receipt and no procedure text.
3. Setting the notice time to 10 minutes sends the near-expiry notice 10 minutes before `endsAt`.

## Mechanism vs default

Mechanism: notices and release checks. The mechanism holds no value. The shipped default template sets today's procedure text and the 2-minute notice time; it is enabled out of the box and a company may replace it or switch it off.

## Out of scope

The release-reason list itself; see [tasks and leases](../map/tasks-and-leases.md).

## Open points

None.

## Folds into

[map/pool-and-shared-machines.md](../map/pool-and-shared-machines.md), "Interactions".

## Sources

See the code citations above.
