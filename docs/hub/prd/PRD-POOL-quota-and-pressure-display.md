# PRD-POOL: Seat warnings visible without a direct link

## Status

Approved PRD · 2026-12-01. Not built.

## Current behaviour

- The Pool page shows host pressure, busy, free slots, and the owner's storage and inode bars [apps/web/src/banneret/PoolPage.tsx:52-83].
- The host report also carries the seat's warning flags for memory (including a new OOM kill), CPU throttling, PIDs and pressure [scripts/banneret/pool/facts.py:82-88].
- No web code renders those flags from the Pool row. Memory, CPU and PID bars appear only when the person's desktop has a direct link to the seat [apps/web/src/banneret/ui/MachineResources.tsx:121-131, 196-230].

## Requirements

- R1. The shared machine's Pool card and the machine resource summary show the owner's seat warning flags from the Pool row when no direct reading is available: "Memory near limit", "Out-of-memory kill", "CPU throttled", "Process limit near", "Under pressure".
- R2. A direct reading, when present, wins over the flags.
- R3. Flags stay owner-only, as the relay already filters them.

## Acceptance criteria

1. With a seat at 90 % memory and no linked desktop, the owner's Pool card shows "Memory near limit".
2. Another person's Pool card for the same host shows no such flag.
3. With a direct link open, the bars show and the flag text is not duplicated.

## Mechanism vs default

Mechanism: display. Thresholds stay the configured warnings (defaults in the map).

## Out of scope

Any history or chart of a person's use. Tracking human activity.

## Open points

None.

## One reading for the sidebar and the dialog

Built with upstream's machine load warnings (sync plan 5.8). The sidebar warning and the Machines dialog take host
memory, disk and pressure, and the judgement on them, from upstream's `HostResources`; the fork keeps only the cgroup,
inode, out-of-memory and pool readings.

- Agent decision, pending review: upstream's fixed levels apply by default; only a company's shared machine whose pool
  sets warnings is judged by them (`host_busy` for memory, CPU and I/O, `quota_percent` also for disk).
- Agent decision, pending review: seat-only limits (seat memory cap, processes, inodes, CPU throttling, slice pressure,
  out-of-memory kills) warn in the Machines dialog only; the sidebar has no wording for them.
- Agent decision, pending review: without a pool's thresholds, pressure inside the person's own slice no longer warns,
  since the machine's own levels already judge it.
- Agent decision, pending review: on Windows only disk space can warn, as upstream reads no memory or CPU pressure
  there; the old 80% host-memory chip is gone.

## Folds into

[map/pool-and-shared-machines.md](../map/pool-and-shared-machines.md), "Quota and host pressure display".

## Sources

See the code citations above.
