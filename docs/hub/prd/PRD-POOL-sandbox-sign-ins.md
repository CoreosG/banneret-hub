# PRD-POOL: Where a sandbox gets its sign-ins: the owner's seat, a personal machine, or none

## Status

Approved PRD · 2026-12-01. Partly built: the read-only mounts (R1 to R5) and the rules in
[Defaults and account ownership](#defaults-and-account-ownership).

The two sections added below, [Sandboxes on personal machines](#sandboxes-on-personal-machines) and
[Outside control mode](#outside-control-mode), are Approved PRD · 2026-12-06. Their direction is the
approver's; the wording is approved by merging the pull request that adds it. Every point marked "agent decision"
is the writer's choice, listed so that it can be changed.

Built (#474, #477, #478, #481, #488, #502, #506, #514), with one gap: the chat does not show O12's connection
sentence. A sandbox on a personal host gets a read-only copy of each sign-in file (P3, agent decision pending
review), which has not run on a real host. Live outside chat stays off until the pool host passes an attended
proof.

## Current behaviour

- `podman run` mounts nothing and passes no credentials. The container's Hub home is `/tmp/banneret` inside the container [scripts/banneret/pool/sandbox.py:53-59].
- The host guide says no host home is mounted [docs/banneret/pool-host.md:86].
- The Pool card tells the person to sign in to providers inside the sandbox [apps/web/src/banneret/SandboxControls.tsx:67-71].

## Requirements

- R1. A sandbox gets the provider sign-in directories of the booking owner's own seat, mounted read-only.
- R2. Only the owner's own OS account on the shared machine is a source: their seat, where they signed in to their providers and Banneret Hub themselves. Never another person's account, and never a shared account.
- R3. The host administrator lists which sign-in directories are mounted (for example Claude's and Codex's config folders) in the root-owned host file. The mechanism holds no value: an empty list mounts nothing. The shipped default template (the example host file) lists the sign-in folders named by each built-in provider profile; a host administrator may replace or empty it.
- R4. If a listed directory is missing in the seat, the sandbox starts without it and the booking card says which sign-in is missing.
- R5. Bookings run through `runner.accounts` (no managed seat) use the home of the account the host administrator maps to that person, the same way.
- R6. The Pool card and the host guide describe this, and stop telling people to sign in inside the sandbox when sign-ins are mounted.

## Acceptance criteria

1. With Claude's folder listed and present in the seat, a new sandbox runs a Claude turn without a sign-in step.
2. Inside the sandbox, writing to the mounted folder fails.
3. A sandbox for person A never contains files from person B's home.
4. With an empty list, behaviour matches today.

## Mechanism vs default

Mechanism: read-only mount of listed directories from the owner's seat. The mechanism holds no value: an empty list mounts nothing. The shipped default template (the example host file) lists the sign-in folders named by each built-in provider profile; it is enabled out of the box and a host administrator may replace it or empty it. Safety: read-only, owner-only.

## Out of scope

The relay or Hub holding, copying or proxying credentials. Token refresh inside the sandbox.

## Open points

- Read-only mounts may break providers that refresh tokens in place. Real unknown: needs a check per provider.
  Outside control mode avoids it for the people who choose that mode: the sandbox holds no sign-in to refresh. It
  does not settle the question for inside mode.

## Sandboxes on personal machines

### Current behaviour

- With `pool.personal` on, a person registers a Linux machine they own as a personal host. Its sandboxes run under
  their own OS account, and only they see or book it
  ([map](../map/pool-and-shared-machines.md#registering-a-personal-host)).
- The personal runner uses rootless Podman, which cannot mount the owner's sign-in folder into the sandbox's own
  user namespace, so it mounts a read-only copy of each sign-in file
  ([map](../map/pool-and-shared-machines.md#personal-linux-runner)).

### Requirements

- P1. A person may run sandboxes on a Linux machine they own. The sandbox runs under the person's own OS account on
  that machine, the account that runs their Hub. There is no seat, no second account and no admin
  mapping.
- P2. The runtime is the one shared machines use: rootless Podman with the gVisor runtime, no capabilities,
  `--pull=never`, an approved image hash, a container store in the person's account folder and a loopback port.
- P3. Sign-ins follow the rules seats follow. The provider sign-in folders listed in `runner.sign_ins` are mounted
  read-only. A source must be a folder owned by the person's own account inside their account folder. A symlinked or
  missing source is skipped, and a missing one is reported through `missing_sign_ins`. The host locks each opened
  folder and checks the container ID, image, mount destination, read-only flag, source device and inode before
  launch and during recovery. A mismatch ends the booking. An empty list mounts nothing. Another person's account
  is never a source.
- P4. A personal machine is a **personal host**. It serves only its owner's bookings. Booking, the queue, the
  per-person caps, the time and idle limits, extending, cancellation, cleanup and the hand-off watcher use the
  same states and rules as on a shared machine.
- P5. The company allows personal hosts with `pool.personal` (`off` | `on`). Absent means `off`, and the shipped
  default template leaves it off. While it is off, a personal host cannot register, and the Pool page does not
  offer the option.
- P6. (agent decision) A personal host registers itself. The relay derives its host ID from the machine and accepts
  the pairing from that machine's owner only, with no pool admin confirmation and no entry in the relay
  configuration for each machine. The machine is already joined, and the owner is the only person it serves.
- P7. Sizes, slots, time limit and idle limit come from the relay's `pool.personal` block, and the machine's own
  host file can only lower them. The machine's owner writes that file. The Pool page says that this machine's
  limits are enforced by a machine its owner controls.
- P8. A personal host appears on the Pool page only to its owner. It adds no slots to anyone else's view and no
  holders or queue to anyone else's host cards.
- P9. (agent decision) A running booking on a personal host satisfies `pool.sandboxes.required` when `pool.personal` is `on`. The
  sandbox machine's claim rules are unchanged.
- P10. Account, folder and image-store cleanup after a booking is the shared-machine cleanup, verified the same way.

Agent decision, pending review (FABLE): stock rootless Podman refuses the idmapped bind that P3's folder mount
needs, so a personal host copies each provider's sign-in file (Claude `.credentials.json`, Codex `auth.json`)
into an owner-only folder under `/run/user/UID` and mounts that copy read-only. The owner's own host runner makes
the copy on the owner's machine; the relay and Banneret Hub never hold or copy it, so the out of scope line above
still holds. Mapping the owner's user ID into the sandbox, so the folder itself could be mounted, was rejected: an
escaped sandbox would then be the owner.

Agent decision, pending review: a personal sandbox gets no Cursor sign-in yet, because which file holds it is not
established. The booking card lists it as missing.

Agent decision, pending review (FABLE): the copy is taken when the sandbox starts and is not updated. A sign-in
the host refreshes during a booking reaches the next one.

### Acceptance criteria

1. With `pool.personal: off`, a machine cannot register as a personal host and the Pool page shows no personal
   host.
2. With it `on`, the owner registers a Linux machine and books a sandbox. It runs under the owner's own OS account
   and the booking reaches `running`.
3. Person B cannot see, book on or receive offers from person A's personal host.
4. With Claude's folder listed and present in the owner's account folder, a sandbox runs a Claude turn without a sign-in
   step. Writing to the mounted folder from inside fails.
5. A symlinked source, a source owned by another account and a source outside the account folder are skipped.
6. Swapping a mounted source with another folder after the lock ends the booking.
7. With `required: on`, a task is claimed from a sandbox on a personal host. With `pool.personal: off`, that booking
   does not exist, so the claim is refused.
8. After cancel, time limit or idle limit, the container is gone and the booking is `ended`.

### Rules this changes

| Existing rule                                                                                                  | Change                                                                                          |
| -------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| POOL-02 boundary: sandboxes on personal machines are not covered                                               | Removed. POOL-02 is amended in place.                                                           |
| The relay accepts a pool pairing only for a configured host ID                                                 | A personal host is the one other case, when `pool.personal` is `on` (P5, P6).                   |
| Sign-ins R2: the source is the owner's own OS account on the shared machine                                    | The source is the owner's own OS account on the machine that runs the sandbox.                  |
| [Required sandbox setting](PRD-POOL-sandbox-required-setting.md), out of scope: sandboxes on personal machines | Removed from out of scope. P9 says how the setting treats them.                                 |
| Pool view shows every host to everyone with `hub.pool`                                                         | A personal host is shown to its owner only (P8).                                                |
| The host enforces every limit ([POOL-01](../decisions/POOL-01-relay-records-host-enforces.md))                 | Still true, but on a personal host the person is the host admin and can change the limits (P7). |
| Seat leases, queue order, booking lifecycle, cleanup, claim rules                                              | Unchanged.                                                                                      |

### Mechanism vs default

Mechanism: `pool.personal`, the personal host kind and its checks. The mechanism holds no value: absent means no
personal host. The shipped default template leaves it off, and a company may turn it on. Safety: read-only,
owner-only sign-in mounts, lock and verify, gVisor, no capabilities.

### Open points

| Question                                                          | Recommended answer                                                                                                                                               |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Who loads the approved image into the person's container store?   | A host kit command the person runs. It loads the approved hash and checks it. The runner never pulls.                                                            |
| Where does the lock live when the person is not a separate admin? | In a folder under the person's runtime folder that only their account can open. The container cannot reach it. Say plainly that the person controls the machine. |
| macOS and Windows machines?                                       | Linux first. Later, macOS and Windows through a Linux VM that the kit manages. gVisor and rootless Podman are Linux features.                                    |

## Outside control mode

### Current behaviour

- Each booking carries its control mode, `inside` or `outside`. An outside sandbox gets no sign-ins and starts no
  agent turn, and a person with no seat gets a throwaway account where the host allows it
  ([map](../map/pool-and-shared-machines.md#sandbox-control-mode)).
- A person opens an outside chat from a running booking once the host's attended proof is configured
  [apps/server/src/banneret/sandbox/OutsideProof.ts].
- The booking card says "Your machine runs the agent. Keep it connected."
  [apps/web/src/banneret/SandboxControls.tsx:132]. The chat header shows only whether the sandbox is connected
  [apps/web/src/banneret/OutsideChat.tsx:161-162].

### What it is

A sandbox has one of two **control modes**.

- **Inside:** the agent runs in the sandbox, with the sign-ins this PRD describes above.
- **Outside:** the sandbox has no sign-ins at all. The agent keeps running on the person's own machine, with their
  own subscription, and works inside the sandbox from a distance.

The mode is a switch on each sandbox, with a default per person. Hosts and companies can allow either mode or
require one.

### Requirements

- O1. A booking carries `control`: `inside` or `outside`. It is part of the signed request, so the host checks it.
  The mode cannot change during a booking. To change it, the person books again.
- O2. The mode comes from the booking's own choice, else the person's default, else the company's default, else
  `inside` (see [Defaults and account ownership](#defaults-and-account-ownership)). A person sets their default in
  their Hub settings. The Pool page and `banneret_sandbox_request` accept the mode.
- O3. Policy. The relay's `pool.sandboxes.control` and the host file's `runner.control` each list the modes they
  allow. A key that is absent allows both (agent decision). The effective list is the modes in both. A booking for a mode outside
  the effective list is refused with 403 `not_offered`. When one mode is left, it is required for every booking on
  that host.
- O4. In outside mode the sandbox has no sign-in: no provider folder, no Git credential, and none of the person's
  keys. Its only identity is the machine key its own Hub makes. Banneret Hub in the sandbox starts no agent thread. It
  only runs tool requests from its owner. `missing_sign_ins` is not reported.
- O5. Without a seat. A new host switch `noSeatBookings` (`on` | `off`) lets people with no seat and no account
  mapping book a sandbox on that host. The effective value is `off` if either the relay request or the host file
  says `off`. A booking without a seat is always outside. The host picks the account at the offer: the person's
  seat, else the account in `runner.accounts`, else a throwaway account when the switch is on and the mode is
  outside. Any other case ends the booking as failed with a plain reason.
- O6. Throwaway account. Each booking without a seat gets its own fresh OS account. One runner account is never
  shared, because bookings could then reach each other's containers. The account:
  - has a UID the host has never used for a seat or an earlier booking, from a range the host file gives (a host with no range never makes one);
  - has a locked password, no login shell and no SSH keys, so nobody signs in as it;
  - has its own account folder, container store, user manager, subordinate ID ranges and quota;
  - has the size's CPU, memory and task limits on its slice, as seats have;
  - is removed at cleanup (O7).
- O7. Cleanup of a throwaway account. After the container is removed and verified gone, the host stops the user
  manager and all processes of the account, removes the account, its account folder, its quota project, its subordinate ID
  ranges and its slice drop-in, and checks that no process and no file owned by that UID is left. A failure is
  `cleanup_failed`. The host keeps the slot and the account's UID until a host admin runs `banneret pool
  cleanup` again. Every step checks its starting state and can run twice.
- O8. Tools. In outside mode Banneret Hub gives the agent its own tools for the sandbox: run a command, read, write and
  edit a file, list and search files. They run in the sandbox through the person's connection to that machine. The
  provider's own shell, file and search tools are turned off for that chat. If a provider cannot turn them off
  for a chat, outside mode is unavailable for that provider, and Banneret Hub says so before the chat starts.
- O9. (agent decision) The chat has no local project files. Its local working folder is empty, so a tool that stays on by mistake
  cannot touch the person's own files.
- O10. Only the booking owner's machines may use the sandbox's tools. The relay stores no command, file name or
  file content.
- O11. Banneret Hub's tools follow the chat's existing approval and read-only rules. A command, write or edit needs the
  same approval the provider's own shell or editor would need. In a read-only chat only read, list and search run.
- O12. The person's machine must stay connected. The booking card and the chat show "Your machine runs the agent. Keep
  it connected." while the mode is outside.
- O13. (agent decision) Disconnect. When the person's machine drops, the sandbox keeps running. A tool request in flight ends at its own
  time limit, and the agent gets a "connection lost" result on return. In outside mode a tool request in progress
  counts as sandbox use for the idle timer, and the time between calls counts as idle. The idle limit then
  ends the booking as it does for any idle sandbox. If the machine returns first, the chat goes on. The idle
  timer stays on the host and sends no sample to the relay.
- O14. Claims (agent decision). The task's claim names the sandbox machine, as it does now, so the claim suffix rules
  work as they do. The thread that keeps the claim runs on the person's machine, and that machine posts the claim's
  heartbeat facts. Required-sandbox admission accepts a Take or claim from the person's own machine when it names the
  owner's running outside booking for that task. Any other claim from an ordinary machine is still refused.
  "A new sandbox" starts the thread on the person's machine and says that the work happens in the sandbox.
- O15. Credentials stay untouched. No part of the product holds, copies or proxies a sign-in for this mode.
  This is the way to use a sandbox without any. It also leaves out the read-only token-refresh question above.

### Acceptance criteria

1. With both modes allowed, the same person books one inside and one outside sandbox. The inside one has the mounts
   its host lists. The outside one has no mount and has no file from the person's account folder.
2. With `runner.control` listing only `inside`, an outside booking returns 403 `not_offered` and the card does not
   offer outside. With only `outside`, the card offers only outside.
3. A person with no seat and no account mapping books on a host with `noSeatBookings: on`. The booking runs under a
   new account. With the switch `off` on either side, the relay returns 403 `not_offered`. A booking for a mode
   outside the effective list is refused the same way. With the switch on but no account for an inside booking, the
   host ends the booking as failed with a stated reason, because the relay cannot see `runner.accounts`.
4. Two bookings without a seat, at the same time: the first's account cannot list, stop or run commands in the
   second's container, and the UIDs differ.
5. After the booking ends, the account, its account folder, its processes and every file owned by its UID are gone. A UID is
   not given to a later booking.
6. A forced removal failure leaves `cleanup_failed`, keeps the slot, and a host admin's second cleanup run
   finishes it.
7. In an outside chat, the provider's own shell and file tools are not available, Banneret Hub's tools are, and a
   command in the sandbox shows in the chat.
8. In a read-only outside chat, a write or a command is refused.
9. Turning the person's machine off for longer than the idle limit ends the booking with `idle_limit`. Turning it
   back on before that continues the chat.
10. With `required: on`, an outside booking lets the person take a task from their own machine. The claim names the
    sandbox machine. A claim from the same machine with no running outside booking for that task is refused before
    a lease write.
11. A person who changes their default mode keeps every running booking in the mode it started with.
12. The relay keeps no command text, file name or file content after an outside session.

### Rules this changes

| Existing rule                                                                                                                 | Change                                                                                                                                              |
| ----------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sign-ins R1: a sandbox gets the owner's sign-in folders                                                                       | Only in inside mode.                                                                                                                                |
| A booking runs under the seat account or a `runner.accounts` account ([POOL-02](../decisions/POOL-02-seats-and-sandboxes.md)) | A throwaway account is the third case (O5, O6). POOL-02 is amended in place.                                                                        |
| POOL-02 rejected "a shared service account for everyone"                                                                      | Still rejected. Each booking without a seat has its own account.                                                                                    |
| Sandbox admission: the relay checks host, size, image and waiting count                                                       | It also checks the mode against the effective list (O3).                                                                                            |
| The relay stores the signed request as proof                                                                                  | The request also carries `control`.                                                                                                                 |
| Booking states: `ending` to `ended` on verified removal                                                                       | Verified removal includes the throwaway account (O7).                                                                                               |
| The idle timer checks whether a sandbox turn is active                                                                        | In outside mode, a tool request in progress counts as active (O13).                                                                                 |
| `pool.sandboxes.required`: a claim needs the task's running booking on the matching sandbox machine                           | Also accepted: a claim from the owner's own machine that names the owner's running outside booking for the task (O14).                              |
| A sandbox thread claims when the booking runs                                                                                 | In outside mode the thread runs on the person's machine.                                                                                            |
| The relay never creates an account; all account operations run on the host                                                    | Still true. The host makes and removes a throwaway account itself, only when its own file turns on `noSeatBookings` and gives a UID range (O5, O6). |
| Seat requests and `workspaces`                                                                                                | Unchanged. Seats still need approval. A person without a seat can use the host only through `noSeatBookings`.                                       |
| No tracking of what people do in reports                                                                                      | Unchanged. The idle check stays on the host.                                                                                                        |
| Host switches ([PRD-POOL-host-switches](PRD-POOL-host-switches.md))                                                           | Add `noSeatBookings`. Same rule: `off` if either side says `off`.                                                                                   |

### Mechanism vs default

Mechanism: the booking `control` field, the `control` lists, `noSeatBookings`, the throwaway account, Banneret Hub's
sandbox tools and the idle rule. The mechanism holds no policy value: an absent `control` list allows both modes,
and an absent `noSeatBookings` means `off`. The shipped default template sets no default mode. `noSeatBookings` is `off` in the default host example and `on` in the sandbox-only host template, where
no seats exist. A company may change or empty any of it. Safety: no throwaway account is shared or reused, no sign-in is
mounted in outside mode, and the person's own files are out of reach.

### Open points

| Question                                                                               | Recommended answer                                                                                                                                                                           |
| -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| How does the code get in and the result get out, without a Git sign-in in the sandbox? | Through the tool channel. Banneret Hub seeds the sandbox work folder from the task's branch, and fetches the result as a patch. The person's own machine pushes, with their own Git sign-in. |
| Should a synced local working folder be an option?                                     | Not by default. It would put the sandbox in the person's own files and add a sync protocol. Keep it as a later mode if the tools prove too slow.                                             |
| Which path carries tool requests?                                                      | The signed connection the person's Hub already uses to reach a joined machine. It adds no relay endpoint. Check that it works for a sandbox before building.                                 |
| Where is the per-person default stored?                                                | In the person's own Hub settings, on each machine. The relay does not keep it.                                                                                                               |
| Which limits apply to one tool request?                                                | A run-time limit and an output size cap, both settings. They ship as safety defaults, and a host may lower them.                                                                             |
| Which provider tools are turned off?                                                   | The shell, file read, write, edit and search tools. Tools that touch no local file follow the existing rules.                                                                                |
| Where does the image of a throwaway account come from?                                 | A read-only image store the host admin fills, shared by all throwaway accounts. `--pull=never` and the hash check stay.                                                                      |
| What if a provider cannot turn its tools off per chat?                                 | Outside mode is off for that provider. Banneret Hub says so.                                                                                                                                 |
| Do the lease clocks need a change for a claim whose thread is on another machine?      | Check against [PRD-TASK-lease-clocks-and-takeover](PRD-TASK-lease-clocks-and-takeover.md). Recommended: the person's machine posts the heartbeat facts for the sandbox claim (O14).          |

## Defaults and account ownership

### Requirements

- D1. A company may set `pool.sandboxes.default_control`. The relay sends it on the signed caller's capabilities.
- D2. A booking with no choice and no saved default uses it. When it is absent or unreadable, the booking is
  `inside`.
- D3. The sandbox reads sign-ins only through the read-only mounts, and cleanup unmounts them. An account tied to
  two people never runs a booking with sign-ins, and a running one ends when its account gains a second person.

Agent decision, pending review: a person's saved default wins over the company default; the company forces a mode with `pool.sandboxes.control`.

Agent decision, pending review: the company default is one value per signed caller, so the relay does any per-person variation and the Hub keeps no person map.

Agent decision, pending review: with no company default, the fallback stays `inside`; companies opt into `outside` with `default_control`.

Agent decision, pending review: a company or fallback default the host does not offer gives way to the mode it does offer, so an inside-only host works as before.

Agent decision, pending review: a relay without `sandbox_control`, and the Personal Pool with no company, keep `inside`.

Agent decision, pending review: a removed seat's account counts as that person's for good, purged or not.

Agent decision, pending review: a booking whose account gains a second person ends with the existing reason `cancelled`.

### For the security review:

- The host keeps no history of `runner.accounts`. Moving a mapped account from one person to another, with no seat
  record for it, is not detected: the new person's sandbox gets whatever sign-ins the old one left in that home.
- The pool service reads `runner.accounts` when it starts, so a mapping edit takes effect on restart.
- If container removal fails, the booking is `cleanup_failed` and the mounts stay until a host admin retries.
  Only the booking account can reach them.
- With no company default, a booking mounts the booking person's own sign-ins. The company default arrives in
  signed capabilities, and a relay can choose either mode, but only within the modes the host file allows.

## Folds into

[map/pool-and-shared-machines.md](../map/pool-and-shared-machines.md), "Sandboxes" and "Mechanism and shipped defaults";
[tasks-and-leases](../map/tasks-and-leases.md) for the claim rule; [glossary](../glossary.md).

## Sources

See the code citations above.
