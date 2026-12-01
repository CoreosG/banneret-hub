# PRD-POOL: Configurable queue policy (wait limit, time limit, extension)

**Status:** Pending approval. Not built.

## Current behaviour

- The queue order is first come, first served per host and size [relay internal/hub/pool/queue.go:192]. This is the mechanism and stays.
- A waiting booking ends after a fixed 2 hours with reason `expired`. No setting changes it [relay internal/hub/pool/queue.go:49].
- `time_limit`, `idle_limit` and `extend` are required settings. Each must match `^[1-9][0-9]*[smh]$`, so "no limit" and "no extension" cannot be expressed [relay-v1/openapi.yaml:3125-3130] [relay internal/hub/pool/config.go:51-55].
- An extension is allowed only when nobody waits on that host. This rule is fixed in code [relay internal/hub/pool/queue.go:242].
- The wait estimate is `(place − 1) × time_limit` [relay internal/hub/pool/queue.go:111-112].
- The host copies `time_limit` and `idle_limit` by hand into its own file. It takes `endsAt` from the relay when given; the idle limit lives only on the host [docs/banneret/pool-host.md:82-83] [scripts/banneret/pool/sandbox.py:139, 223-231].

## Requirements

- R1. `pool.sandboxes.wait_limit`: how long a booking may wait before it ends with `expired`. A value `none` means it waits until cancelled.
- R2. `pool.sandboxes.time_limit` accepts `none`. With `none`, a running booking has `endsAt: null` and ends only on cancel, idle limit, reboot or failure.
- R3. `pool.sandboxes.extension`: one of `never`, `when_line_empty`, `always`. `extend` (the step) is required only when extension is not `never`.
- R4. `pool.sandboxes.idle_limit` accepts `none`.
- R5. The relay sends the effective `time_limit` and `idle_limit` to the host in the policy reply. The host uses them, capped by its own file when the file sets them. No hand copy is needed.
- R6. The wait estimate is null when `time_limit` is `none`.
- R7. The mechanism holds no value: a key absent from the pool configuration means "no rule" (no wait limit, no time limit, no idle limit, no extension rule, no per-person cap). The shipped default template sets a wait limit of 2 h, the 2-hour time limit, an idle limit of 20 min, no extension (`never`), and per person 1 running and 1 waiting. It is enabled out of the box and a company may replace it or switch any part off.
- R8. Queue order stays first come, first served. It is not a setting.
- R9. The Pool is opt-in: off on a new relay, including one started from the configuration the fork ships. The example config sets `pool.enabled: false`; a company turns the Pool on in its relay configuration.

## Acceptance criteria

1. With `wait_limit: 30m`, a booking waiting 31 minutes reads `ended` with reason `expired`.
2. With `wait_limit: none`, a booking still waits after 24 hours.
3. With `time_limit: none`, a running booking has `endsAt: null` and the Pool card shows no end time and no wait estimate.
4. With `extension: never`, `POST /pool/sandboxes/{id}/extend` returns 409 `pool_limit_reached` and the card shows no Extend button.
5. With `extension: always`, extend succeeds while another booking waits on the same host.
6. A host whose file sets `time_limit: 1h` runs a booking for at most 1 h even when the relay says 2 h.
7. A relay started from the example config has the Pool off. With `pool.enabled: true` and no other change, a booking waits at most 2 h, runs at most 2 h, ends after 20 idle minutes, cannot be extended, and each person has at most 1 running and 1 waiting.
8. With no `time_limit`, `wait_limit`, `idle_limit` or `extension` key, the relay starts and applies none of these limits.

## Mechanism vs default

- Mechanism: first come, first served per host and size; the settings above; the host cap.
- Policy: wait limit, time limit, idle limit, extension rule and step, per-person running and waiting caps, whether a host offers seats and whether names show in the queue ([PRD-POOL-host-switches](PRD-POOL-host-switches.md)). The mechanism holds no value. The shipped default template sets the R7 values; it is enabled out of the box and a company may replace it or switch it off.
- Opt-in: the Pool itself (R9).
- Safety, on by default: host-file caps on every limit, the host's checks on each offer, sandbox confinement.
- Fixed rule (no setting changes it): owner-only quotas and no human activity in reports.
- Pool administration is a named permission (`pool.manage`), not a role name ([PRD-PLUG-neutral-1-provider-seams](PRD-PLUG-neutral-1-provider-seams.md) R8).

## Out of scope

Priorities, fair-share or any order other than first come, first served. Per-role limits. Billing.

## Open points

- Pool rules are company configuration, not product rules (agent decision, pending approval): a time limit or extension rule in code would bind every company to one company's choice.
- Pool administration is a named permission, not the Founder role check (agent decision, pending approval): a role name in code is policy, and a company without that role could not run a pool.
- Two fixed trust levels (`staff`, `community`) are rejected: a fixed tier is policy in code ([PRD-POOL-host-switches](PRD-POOL-host-switches.md)).

## Folds into

[map/pool-and-shared-machines.md](../map/pool-and-shared-machines.md), "Mechanism and shipped defaults" and the booking state table.

## Sources

relay internal/hub/pool/queue.go:49, 241-242; relay internal/hub/pool/config.go; relay internal/hub/pool/store.go:112; relay internal/hub/enrolment/pool.go:87; scripts/banneret/pool/provision.py:57-75, 84; `relay-v1/openapi.yaml:3114-3143`; `examples/pool-config.json`.
