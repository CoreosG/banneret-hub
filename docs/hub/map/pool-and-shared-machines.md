# Pool and shared machines

> Reflects fork `dc78f29f` (0.1.1307) and relay `1b83753c`. Map = shipped and approved.

## What it is

A **shared machine** is a Linux server that a company offers for everyone's work and sandboxes. On it, each
person gets a **seat**: their own OS account with its own home, disk quota, resource limits and Banneret Hub
server. The person signs in to their providers (Claude, Codex, Git) and to Banneret Hub inside their own seat,
so nobody else can use those sign-ins. A seat is also a **machine** of its own once it joins the company.

A shared machine also runs **sandboxes**: throwaway containers booked for a limited time. People and their
agents ask for one on the **Pool** page or through agent tools. Requests wait in a **queue**, first come, first
served. The relay only records requests, the queue and the host's reports. The **pool service** on the host
decides what may run there, starts and stops everything, and enforces every limit
[relay-v1/README.md:1814-1882] [docs/banneret/enterprise.md:439-454].

The Pool page shows each person their own quota, and shows everyone the host's pressure and free sandbox slots.
It never shows human activity [relay-v1/README.md:1840-1842].

## Parts

| Part                                         | Where it lives                                         | What it does                                                                                                                                                                                              |
| -------------------------------------------- | ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pool configuration                           | relay config block `pool` (`PoolConfig`)               | Hosts, their ceilings, warning thresholds, sandbox sizes, time limits, per-person caps, approved images [relay internal/hub/pool/config.go:14-29] [relay-v1/openapi.yaml:3114-3143]                       |
| Pool store                                   | relay SQLite, four tables                              | Host reports, seat quotas, seat requests, sandbox bookings [relay internal/hub/pool/schema.go:13-18]                                                                                                      |
| Pool routes                                  | relay, under `/relay/v1/pool`                          | Host enrolment, host facts and next-offer calls, Pool view, seat requests, bookings, admin view [relay internal/hub/enrolment/pool.go:104-176]                                                            |
| Pool service (`banneret-pool.service`)       | host, `/opt/banneret-pool/banneret pool agent --apply` | Reads host pressure and seat quotas, posts facts every 30 s, pulls sandbox offers, runs bookings [scripts/banneret/pool/banneret-pool.service:8] [scripts/banneret/pool/banneret:84-130]                  |
| Host kit commands                            | host, `/opt/banneret-pool/banneret pool <cmd>`         | `filesystem`, `join`, `agent`, `seat`, `seat-remove`, `cleanup`; each previews unless `--apply` [scripts/banneret/pool/banneret]                                                                          |
| Seat service (`banneret-seat-<uid>.service`) | host, in `user-<uid>.slice`                            | The person's own Banneret Hub on a loopback port [scripts/banneret/pool/provision.py:128-141]                                                                                                             |
| Sandbox runner                               | host, `sandbox.py`                                     | Durable bookings; rootless Podman with the gVisor runtime under the person's user manager [scripts/banneret/pool/sandbox.py:28-81, 83-257]                                                                |
| Pool page (`/pool`)                          | web                                                    | Host cards, seat request, own quota, sandbox launch and booking cards [apps/web/src/banneret/PoolPage.tsx:115-151] [apps/web/src/banneret/SandboxControls.tsx]                                            |
| Offer a machine page (`/offer-machine`)      | web                                                    | For the **pool administrator** (holder of `pool.manage`): confirm host pairings, approve seat requests, show the seat command, set requested ceilings [apps/web/src/banneret/PoolFounderPage.tsx:177-306] |
| Resource readings                            | web `MachineResources`, app server `MachineReading.ts` | Host pressure chip, own memory, CPU, PIDs, disk and inode bars [apps/web/src/banneret/ui/MachineResources.tsx] [apps/server/src/banneret/resources/MachineReading.ts]                                     |
| Agent tools                                  | app server MCP                                         | `banneret_pool_status`, `banneret_sandbox_request`, `banneret_sandbox_status`, `banneret_sandbox_cancel` [apps/server/src/banneret/agents/tools.ts:603-638]                                               |
| Sandbox hand-off watcher                     | app server                                             | Tells the requesting thread when a task's booking changes state [apps/server/src/banneret/agents/SandboxHandoff.ts:70-148]                                                                                |

## Behaviour

### Turning the Pool on

- The relay advertises the section `{id:"pool",kind:"pool",version:1,flags:[...]}` only when `pool.enabled` is
  true [relay internal/hub/enrolment/server.go:315-318].
- A person sees the section, the Pool page and the agent tools only with permission `hub.pool`
  [relay internal/hub/enrolment/machines.go:230-233, 271-272] [relay internal/hub/enrolment/pool.go:87].
- With the pool enabled, the relay advertises `pool_manage` to holders of `pool.manage`. The client shows
  **Offer a machine** in the sidebar and opens its page when the environment grants maintain access and
  the relay advertises this section for a holder. On older relays that omit support for `pool.manage`,
  the client uses the `pool` section and `relay.admin`.
  [relay-v1/README.md](../../banneret/relay-v1/README.md#pool-management-controls)
- A relay schema change of any pool table drops and recreates all four tables [relay internal/hub/pool/schema.go:21-50].
- At start the relay ends bookings on hosts no longer configured (reason `host_removed`) and deletes their
  reports, quotas and requests [relay internal/hub/pool/schema.go:62-71].

### Optional Pool contract settings

- The shipped Pool example is off. When enabled with its example policy, bookings wait up to 2 h,
  run for 2 h, and idle for 20 min. Extension is off, with one running and one waiting booking per person.
- With `queue_policy`, the relay publishes the effective scheduling settings in
  `workflow.pool.sandboxes` and sends hosts the effective run and idle limits in `queuePolicy`.
  The host enforces the lower of each relay limit and its local ceiling. Omitted limits and `none` leave
  the corresponding limit unset. Offers hold a running slot and count toward the waiting cap until acknowledged.
- While an extension is pending, the booking card shows the proposal separately from the confirmed deadline.
  The current host checks its deadline before acknowledging an applied extension on the same offer and machine.
  The container runtime enforces the local cap. Acknowledgement clears the pending directive.
  Extend is hidden when extensions are off and disabled while a proposal is pending.
- `pool.sandboxes.required` is off unless set. When it is on, the Pool must be enabled and have an approved
  image, or the relay's config does not load.
  Every signed caller receives the requirement, including people who cannot browse the Pool.
  Take and the start-task prompt offer only sandboxes. If booking is unavailable, the Hub
  explains why before writing a claim. Take, claim completion and resumption read the current signed
  policy. If sandboxes are required, Hub checks a running booking for the enrolled person, current
  machine and signed task reference. Unknown policy blocks work admission. Release, withdrawal and
  release repair remain available.
- With `missing_sign_ins`, the host can report provider IDs for the current offer.
  Only the owner sees the nonempty list in its booking. An empty list clears it.
- With `oom_kill`, a host that has received the flag in its facts reply can report a seat OOM-kill warning.
  The relay sends it only to that seat's owner. If the relay refuses the field with 400, the host
  clears its cached flag and retries once without the warning.

See the [shared-machine contract](../../banneret/relay-v1/README.md#shared-machines).

### Sandbox control mode

With the relay's sandbox control flag, its policy and the local host file offer the intersection
of allowed modes. Each new booking keeps the mode in its signed request. A confirmed
person session can save a default or explicitly choose a mode for one booking. A request
from any other session must omit the mode.

A booking takes the first of:

1. The mode chosen for that booking.
2. The default the person saved on the machine.
3. The company's `pool.sandboxes.default_control`, read from the signed caller's capabilities, so a
   relay can set it by person.
4. Inside. A company opts into outside, where the sandbox gets no sign-ins, with `default_control`.

A host that does not offer the mode from step 3 or 4 gets the mode it does offer. A chosen or saved
mode it does not offer is refused. A relay without the control flag books inside, and so does the
Personal Pool with no company while nothing is saved.
[control.ts](../../../apps/server/src/banneret/sandbox/control.ts)

An outside booking starts a container without sign-in mounts. Its Hub refuses provider turns.
On a shared host that allows no-seat bookings, a person without a seat or a mapped account
gets a fresh account for that booking. The account has its own user manager, storage, quota
and limits. Its UID stays reserved after cleanup. The host verifies container removal before
removing the account, home, quota, subordinate IDs and slice configuration. A cleanup failure
holds the slot until the administrator retries cleanup.

The relay contract requires revoked booking keys to be withdrawn from the queue. Removing a
person withdraws all their queued bookings. An acknowledged booking receives the usual stop
directive, and its slot stays occupied until the host completes cleanup. This applies to both
control modes.

Outside collaborators need a ready or active seat for inside bookings by default. Outside-mode
bookings also require member admission by default, including when a seat exists. A relay operator
can opt in using `pool.sandboxes.allow_outside_collaborators`. Pool permissions and host eligibility
still apply. An account mapping count only affects host-account eligibility.

The Pool card offers the modes the host allows. When a temporary account is required, the
booking choice is outside only. The booking card shows the absence of sign-ins and identifies
a temporary account when the host reports it. Settings → Banneret shows the selected
machine's default mode and names Claude as the provider for outside control. Pool and Settings
show a mode selector only to a confirmed person session. Other sessions see the default as text.

A configured host offers one TLS endpoint on its private network. To verify the direct
connection, the Hub reads the owner’s running booking, checks the host’s certificate pin
and uses the enrolled machine key from the signed booking to request and answer a fresh
challenge. The host verifies the request signature before creating the challenge and rejects
reused requests. It checks that the booking still names the same running sandbox before and
after the probe. The relay carries the endpoint address and certificate pin. It carries no tool traffic.

Live outside chat is off until Hub and the pool host are configured with a root-controlled
attended proof signed by that host for the running Hub version and the attended run. A person
opens an outside chat from a running booking. Claude starts in an empty local directory with its
built-in tools off. The chat header says "Your machine runs the agent. Keep it connected."
[apps/web/src/banneret/OutsideChat.tsx].
Its sandbox file tools and command tool use one signed operation per TLS
challenge. Commands and writes require approval each time. Plan mode permits reads only. Outside
tools require a turn sent by a verified person. Booking notices do not start outside turns. The
host tracks active tool calls for idle expiry. Disconnecting leaves the chat and booking in place
until the booking ends. A claim for an outside booking comes from the bound chat or the verified
person's Pool UI. Admission verifies a fresh proof from the requesting machine for the owner's
running booking on that task.

### Offering a shared machine (joining a shared machine)

1. The host administrator installs the kit under `/opt/banneret-pool` and writes `/etc/banneret-pool.json`
   with the relay origin, host ID, Hub version, local ceilings, sizes and warnings [docs/banneret/pool-host.md:8-22].
2. `banneret pool filesystem <N>G --apply` creates an XFS image on the ext4 data disk at
   `/srv/banneret-data/member-homes.xfs` and mounts it at `/srv/banneret-homes` with `loop,prjquota,nodev,nosuid`.
   It refuses a non-ext4 data disk, symlinks, a size mismatch or covering existing files
   [scripts/banneret/pool/provision.py:10-12, 33-54].
3. `banneret pool join --apply` makes an Ed25519 host key, calls `POST /pool/hosts/enroll/start` and prints a
   pairing URL and code. It polls `enroll/poll` until approved, then saves the token in
   `/var/lib/banneret-pool/credential.json`. An interrupted join resumes with the same key
   [scripts/banneret/pool/relay.py:58-89].
4. The relay accepts a pool pairing only for a configured host ID. Pool pairing IDs start with `pr_host_`
   [relay internal/hub/enrolment/enrol.go:134-139] [relay internal/hub/store/relay.go:245].
5. A pool administrator confirms or refuses the pairing on **Offer a machine** with the 8-character code
   (`[A-Z2-7]{8}`) [apps/web/src/banneret/PoolFounderPage.tsx:214-247] [relay internal/hub/enrolment/pool.go:178-201].
6. The host credential may make only host calls. Ordinary device tokens make the person calls
   [relay-v1/README.md:1822-1825] [relay internal/hub/enrolment/signed.go:137-143].

Every pool call is signed: `relay/v1\nPOST\n<target>\n<device>\n<counter>\n<sentAt>\n<body>`, Ed25519, with a
microsecond counter. Pool calls have no query string, and a non-canonical target is refused as `malformed`
[scripts/banneret/pool/relay.py:37-55] [relay internal/hub/enrolment/pool.go:17-21].

### Registering a personal host

When `pool.personal` is on, a confirmed person session can register the joined Linux machine through the
Hub server. The relay derives the personal host ID from the signing machine. It issues a host-only
credential for the runner's separate key, and the Hub writes it in owner-only local state. The relay
authorizes host calls while the original machine remains joined and personal hosts are allowed.

A personal host appears only in its owner's Pool view. Launching or cancelling one of its sandboxes requires a confirmed person session, including launches that use the saved control mode. The host offers no seats.
The relay's `pool.personal` ceilings bound the slots, sizes, run time and idle time from the host file.
The same queue policy, per-person caps and signed booking checks apply. The running booking names the
sandbox's separate enrolled machine and can satisfy a required-sandbox rule for the matching task.
The personal setting is off when omitted. Turning it off hides the hosts and ends their placements.

### Host reports and policy

- The pool service posts one full report every 30 s to `POST /pool/hosts/facts`. It replaces the previous one
  [scripts/banneret/pool/banneret:105, 130] [relay internal/hub/pool/store.go:40-83].
- The report holds limits, sizes, `contention`, the running sandbox IDs and one row per ready seat
  [scripts/banneret/pool/facts.py:89-94].
- The reply is the **effective policy**. Each host switch is on only if both the relay request and the
  host file say on. The policy includes only sandbox size names from both sides. For shared names,
  each size ceiling and slot count is the lower of the two, and a missing slot entry counts as zero.
  A size with zero effective CPU is absent from both effective maps and requests for it return 403 `not_offered`.
  The reply also includes configured warnings and pending directives
  [relay-v1/README.md](../../banneret/relay-v1/README.md#shared-machines).
- The Pool card shows holder and queue counts. The relay returns empty holder and queue lists when the
  effective `showNames` switch is off. When on, the lists include person IDs.
- The host protocol carries person IDs in seat reports and sandbox offers regardless of `showNames`.
  Member-facing seat and booking responses carry only the caller's own status and omit person IDs.
  Seat-request Needs items name the host. The pool management response includes the requester ID so
  an approver can identify the request and prepare the seat.
- The host caches the reply in `/var/lib/banneret-pool/policy.json` [scripts/banneret/pool/banneret:105-106].
- A host is `reporting` for 2 minutes after its last report. A host that never reported has null policy and
  contention [relay internal/hub/pool/view.go:41] [relay-v1/README.md:1828-1831].
- A host refuses a seat policy that names another host, exceeds its own file, or has workspaces off
  in either the effective policy or the host file
  [scripts/banneret/pool/provision.py:106-127]. A hostile relay can lower limits but never raise them.

### Personal Linux runner

**Default workspace.** A Linux owner can register a personal host in **Settings → Environments** without joining a company. The Default workspace shows its own **Pool** entry. The local Pool adapter persists owner-only offers and receipts. The existing runner handles the same sandbox startup, timeout and cleanup states under the owner's OS account. Company Pool reads stay scoped to their relay. [Personal Pool setup](../../banneret/pool-host.md#personal-pool-with-no-company)

**Settings scope.** Environments uses the active workspace and selected machine. Company host controls wait for that company's Pool data. The local registration can only be removed in Default. The saved control mode is displayed as text for unverified sessions.

**Booking controls.** The form reads the person's default control preference and intersects it with the host's supported modes. The personal host card shows the outbound network policy and allowlist count. **Edit** opens the allowlist for that environment. A confirmed person session is required for registration and the local settings and booking RPCs. The allowlist addresses stay on the owner machine and apply to new sandboxes. [Pool page](../../../apps/web/src/banneret/PoolPage.tsx) [Personal host settings](../../../apps/web/src/banneret/PersonalPoolSettings.tsx)
**Status:** Approved · 2026-12-01

The host kit's `pool agent --personal HOST_FILE` and `pool cleanup --personal HOST_FILE` use a local,
owner-only host credential. The signed offer must name that credential's person. The runner uses its own OS
account and the same booking states, limits and cleanup as the shared runner.

The personal runner checks that Podman is rootless and its store is inside the owner's home. It gives each
booking a separate user namespace and bridge, and verifies the bridge policy before it starts the container.
New connections to the host, private or tailnet ranges, and non-default host routes are blocked. The owner can
allow named routed ranges with `runner.network_allow`. If the host's routes or the policy change, the runner
ends the booking.

A personal sandbox gets a copy of each configured sign-in, because rootless Podman cannot mount the owner's
folder into the sandbox's separate user namespace. From each folder in `runner.sign_ins`, opened without
following symlinks, the runner copies only the provider's sign-in file (`.credentials.json` for Claude,
`auth.json` for Codex; Cursor's is not copied yet) into an owner-only folder under the user's runtime
directory, and mounts that copy read-only. The sandbox never runs under the owner's user ID. A missing sign-in is reported on the
booking card. The copy is taken at start, so a sign-in refreshed later reaches the next booking. The runner
checks the ID, image, mount destination, read-only flag, and the identity of the source folder and the copy
before launch, on recovery and while running. A mismatch ends the booking and starts verified cleanup.
Cleanup deletes the copy and leaves the owner's existing account and approved image in place. The person
controls the machine that enforces the limits. [sandbox.py](../../../scripts/banneret/pool/sandbox.py)

### Seats

A seat is created by hand by the host administrator. The relay never creates an account
[relay-v1/README.md:1917-1921].

1. A person with `hub.pool` presses **Request a workspace on a shared machine** on a host card. This calls
   `POST /pool/workspaces` and stores a request in state `asked` [apps/web/src/banneret/PoolPage.tsx:144-160]
   [relay internal/hub/pool/store.go:163-191]. The card hides the button when the effective workspace
   switch is off. Requests and approvals return 403 `not_offered` while the switch is off.
2. The request appears in Needs you for the pool administrator as `workspace_request`
   [relay internal/hub/enrolment/needs.go:169-191].
3. The pool administrator presses **Approve workspace**. The relay approves only while seats plus approved
   requests stay below the effective `workspaceLimits.max`, else `pool_limit_reached`
   [relay internal/hub/pool/founder.go:108-137].
4. The administrator enters login, UID and seat port; the page shows the exact command
   `/opt/banneret-pool/banneret pool seat <person> <login> <uid> <port> --apply`
   [apps/web/src/banneret/PoolFounderPage.tsx:140-173].
5. The host runs it. `provision` checks the values, reserves the seat in `seats.json`, sets the XFS project
   (project number = UID) and its hard disk limit, writes the slice drop-in, creates the account with
   `useradd`, chowns the home and starts `banneret-seat-<uid>.service` [scripts/banneret/pool/provision.py:78-143].
6. The next host report carries the seat as `ready_to_join`. The relay then deletes the request row
   [scripts/banneret/pool/facts.py:86] [relay internal/hub/pool/store.go:53-64].
7. The person forwards the seat port over SSH, runs `banneret pair` in the seat, and joins the seat to the
   company as a machine. See [workspaces and enrolment](workspaces-and-enrolment.md)
   [docs/banneret/enterprise.md:35-49].

**Isolation of a seat.**

| Limit                                                           | How it is enforced                                                                                 | Source                                            |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| Own OS account, home `0700` under `/srv/banneret-homes/<login>` | `useradd -M`, `mkdir mode=0o700`, `chown`                                                          | [scripts/banneret/pool/provision.py:115, 125-127] |
| Disk                                                            | XFS project quota `bhard=<disk>`                                                                   | [scripts/banneret/pool/provision.py:117-118]      |
| CPU, memory floor, memory cap, tasks                            | `user-<uid>.slice.d/60-banneret.conf`: `CPUQuota=<cpu×100>%`, `MemoryLow`, `MemoryMax`, `TasksMax` | [scripts/banneret/pool/provision.py:119-124]      |
| Ports                                                           | `SocketBindAllow=tcp:<port>`, `SocketBindDeny=tcp:20000-29999`                                     | [scripts/banneret/pool/provision.py:123]          |
| Hub server                                                      | `User=<login>`, `Slice=user-<uid>.slice`, `UMask=0077`, binds `127.0.0.1:<port>`                   | [scripts/banneret/pool/provision.py:129-138]      |
| Filesystem                                                      | `nodev,nosuid` on the homes image                                                                  | [scripts/banneret/pool/provision.py:52]           |

The host administrator can read everything on the machine [docs/banneret/enterprise.md:441-442].

**Seat request states (relay).**

| State                 | Stored in                                     | Event                                             | Next                                  |
| --------------------- | --------------------------------------------- | ------------------------------------------------- | ------------------------------------- |
| (none)                | none                                          | Person requests on a host with workspaces offered | `asked`                               |
| `asked`               | `pool_requests`                               | Pool administrator approves within capacity       | `approved`                            |
| `asked` or `approved` | `pool_requests`                               | Host report contains the person's seat            | row deleted; seat row `ready_to_join` |
| `ready_to_join`       | `pool_quotas`, rebuilt from every host report | Host stops reporting the seat                     | row gone at the next report           |

Requests and approvals persist in the relay store. Seat rows are rebuilt from each report
[relay internal/hub/pool/store.go:48-64].

**Removing a seat.** The host administrator runs
`/opt/banneret-pool/banneret pool seat-remove <person> --apply` [scripts/banneret/pool/provision.py, `remove_seat`].
It touches only that seat, and running it again finishes a removal that stopped part way.

1. The seat is marked `removing`. It takes no new sandbox, the host reports it as `suspended`, and the pool
   service ends its bookings through normal cleanup. The command waits up to two minutes for that.
2. The seat service is stopped and disabled, the account is locked, expired and given no shell, its processes
   end, and its unit and slice limits are removed.
3. The seat is marked `removed`. The next host report leaves it out, so the relay drops its row and its place
   and port are free. Its login and UID stay reserved.
4. The machine the seat's Hub joined with at this host's relay is revoked, signed with that machine's own
   credential as its **Leave** does [scripts/banneret/pool/relay.py, `revoke_seat_machine`]. As for Leave, a
   machine already revoked, or unknown to the relay, counts as done. If the call fails, or the seat's Hub joined
   a relay at an address other than the host file's, the command says so and exits; the seat stays locked.
5. The home stays, mode `0700`. Only `--purge` deletes it and its quota project, and only after step 4.

| Seat record in `seats.json` | Event                                               | Next     |
| --------------------------- | --------------------------------------------------- | -------- |
| reserved (`ready: false`)   | `seat` finishes                                     | ready    |
| reserved or ready           | `seat-remove`                                       | removing |
| removing                    | Sandboxes ended, service stopped, account locked    | removed  |
| removing                    | A sandbox is still there after two minutes          | removing |
| removed                     | Revocation fails, or the join is at another address | removed  |
| removed                     | `seat-remove --purge`, no machine left to revoke    | purged   |

No timer suspends, expires or purges a seat.

**From the app.** When the relay lists seats, **Offer a machine** shows them per host. **Remove…** previews the
removal, with deleting files as a separate tick, then shows the two commands to run on the host: the preview and
`--apply`. The app runs nothing there. After **I've run it** the seat reads **Removing** and the page re-reads
every 15 s: a seat no longer listed is reported removed, with a way to what to do if the command could not leave
the company; **Show command** on a seat still reported more than three minutes later says to run it again. What
the admin said they ran is kept in the window only; a removal the host reports shows as Removing to anyone. A seat whose person ID is not a plain name is not listed, since the ID goes into a root command.
A relay that sends no seat list shows nothing new
[apps/web/src/banneret/SeatRemovalControls.tsx, seatRemoval.logic.ts].

### Sandboxes

A person, or their agent, books a sandbox on a host with a size and an approved image digest.

1. `POST /pool/sandboxes` with `{hostId,size,image,taskId?}`. The relay checks the host is configured and
   has reported the requested size and offers slots for it (a host that has gone quiet still accepts requests; it is
   offered nothing until it reports again [relay internal/hub/pool/queue.go:60-67, 170]), the image is listed, and the person's waiting count is below `per_person.waiting`. It stores the
   signed request itself as proof [relay internal/hub/pool/queue.go:59-90] [relay internal/hub/enrolment/pool.go:151-158].
2. When the host has a free slot of that size and is not busy, it calls `POST /pool/hosts/next`
   [scripts/banneret/pool/banneret:108-115].
3. The relay offers the oldest waiting booking of that size whose owner runs fewer than `per_person.running`
   bookings. The offer carries the original signed body, the owner machine's public key, a fresh `offerId`
   and a 60-second deadline [relay internal/hub/pool/queue.go:161-210].
4. The host verifies the signature, host, size, digest against its local image map, slot count and size
   ceilings. It runs the booking as the person's seat account, or an account in `runner.accounts`
   [scripts/banneret/pool/sandbox.py:92-143]. A host that joined with a company admin key also starts only
   the images the [signed machine policy](safety.md#permission-modes-and-managed-policy-inherited-from-t3-code)
   pins, and none while the last policy served failed verification. It follows an admin key rotation as a Hub
   does [scripts/banneret/pool/relay.py, `refresh_machine_policy`].
5. The container's Hub must be paired and joined by the owner within 180 s. The host then reports `running`
   with the sandbox's machine ID [scripts/banneret/pool/sandbox.py:142, 212-225].
6. The booking ends on cancel, time limit, idle limit, host reboot or failure. Cleanup removes the container
   and verifies it is gone [scripts/banneret/pool/sandbox.py:202-257].

Turning Shared machines off stops new seat and sandbox requests and sandbox extensions. A booking's
owner can still read its state and cancel it, including through MCP. The owner releases any active
sandbox claim as usual before cancelling through MCP.

**Sandbox runtime (shipped).** `podman run` through `systemd-run --user --machine <login>@.host` with
`--runtime=runsc` (gVisor), `--cap-drop=ALL`, `--security-opt=no-new-privileges`, `--pull=never`,
`--image-volume=ignore`, `--cpus`, `--memory`, `--storage-opt size=`, and the Hub published on
`127.0.0.1::3793`. The host needs rootless Podman with `runsc`, subordinate ID ranges and a
container store inside the seat's home. The root-owned host file's `runner.sign_ins` map specifies
which provider directories are mounted read-only. Sources are directories the booking person owns, relative
to the booking person's seat home or their dedicated `runner.accounts` home. A missing or symlinked
source is skipped. The host pins each opened directory in a root-owned path accessible to the booking
account. It verifies the container ID, image, mount destination, read-only flag, source device and
inode before launch and during recovery. A mismatch ends the booking. When the relay advertises `missing_sign_ins`, the host returns provider IDs
at the running acknowledgement and the booking person sees the names on the Booking card.
An empty mount map mounts nothing. See the [host guide](../../banneret/pool-host.md#sandbox-runner).

**Whose sign-ins.** Sign-ins are never copied. The sandbox reads the owner's directories through
the read-only mounts, and cleanup removes the container and then unmounts them. An account that
`runner.accounts` or any seat record, removed seats included, also gives to someone else runs no
booking with sign-ins. The pool service checks this at the offer and on every pass, and ends a booking
whose account has gained a second person.
The host setup command verifies the backing image’s XFS UUID against `filesystemUuid` in the root-controlled host configuration before mounting it. Formatting a new image requires a separate confirmation.
Use the [Linux host setup and attended integration checklist](../../../scripts/banneret/pool/HOST-SETUP.md)
for the runtime packages, quota filesystem, fixture image store and real-host validation.

**Booking states.** Relay states are stored in `pool_bookings`; host phases in `/var/lib/banneret-pool/bookings.json`.

| Relay state          | Event                                                                                                                | Next                                                  | Who                       | Source                                                                       |
| -------------------- | -------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ------------------------- | ---------------------------------------------------------------------------- |
| `waiting`            | Host with room pulls                                                                                                 | `offered`                                             | relay                     | [relay internal/hub/pool/queue.go:206-208]                                   |
| `waiting`            | Owner cancels                                                                                                        | `ended` (`cancelled`)                                 | relay                     | [relay internal/hub/pool/queue.go:222-223]                                   |
| waiting or offered   | Effective wait limit passes                                                                                          | `ended` (`expired`)                                   | relay, on every pool call | [relay internal/hub/pool/queue.go:49]                                        |
| `offered`            | Host reports `starting` with the offerId                                                                             | `starting`                                            | host                      | [relay internal/hub/pool/queue.go:263-264]                                   |
| `offered`            | 60 s deadline passes                                                                                                 | `waiting`, same place                                 | relay                     | [relay internal/hub/pool/queue.go:48]                                        |
| `offered`            | Owner cancels                                                                                                        | `ended` (`cancelled`), slot freed, no directive       | relay                     | [relay internal/hub/pool/queue.go:222-223]                                   |
| `starting`           | Host reports `running` with machineId                                                                                | `running`, deadline set if a running limit exists     | host                      | [relay internal/hub/pool/queue.go:318-326]                                   |
| `starting`           | Start fails, or 180 s pass (`startup_timeout`, `startup_failed`)                                                     | `ending`                                              | host                      | [scripts/banneret/pool/sandbox.py:209-217]                                   |
| `starting`/`running` | Owner cancels                                                                                                        | `ending` with directive `cancel`                      | relay                     | [relay internal/hub/pool/queue.go:224-225]                                   |
| `running`            | Owner requests an extension allowed by policy                                                                        | Pending `extend` directive                            | relay                     | [Shared-machine contract](../../banneret/relay-v1/README.md#shared-machines) |
| `running`            | Current host acknowledges its applied deadline                                                                       | Store `endsAt` and clear directive                    | relay                     | [Shared-machine contract](../../banneret/relay-v1/README.md#shared-machines) |
| `running`            | `endsAt` reached (`expired`), idle limit (`idle_limit`), reboot (`host_restarted`), runtime error (`runtime_failed`) | `ending`                                              | host                      | [scripts/banneret/pool/sandbox.py:203-233]                                   |
| `ending`             | Verified removal                                                                                                     | `ended`                                               | host                      | [scripts/banneret/pool/sandbox.py:235-254]                                   |
| `ending`             | Removal fails                                                                                                        | `cleanup_failed`; host keeps the slot (`quarantined`) | host                      | [scripts/banneret/pool/sandbox.py:239-256]                                   |
| `cleanup_failed`     | Admin runs `banneret pool cleanup <sandbox> <offer> --apply`                                                         | `ended`                                               | host admin                | [scripts/banneret/pool/sandbox.py:145-158]                                   |
| `ended`              | 7 days pass                                                                                                          | row deleted                                           | relay                     | [relay internal/hub/pool/queue.go:50]                                        |

Rules that hold across states:

- Host state updates must carry the current `offerId`. Otherwise 409 `stale_offer`; a forbidden move gets 403
  `forbidden`. Both return `{error, current:{sandboxId,state,offerId?}}` [relay internal/hub/pool/queue.go:285-317]
  [relay internal/hub/enrolment/pool.go:51-64].
- `freeSlots` per size = local slots minus local bookings in any phase. The relay also stops offering when
  held bookings reach the effective slot count [scripts/banneret/pool/sandbox.py:160-164]
  [relay internal/hub/pool/queue.go:177-189].
- Directives (`cancel`, `extend`) ride on facts and next replies, at most 100, oldest first, until confirmed
  [relay internal/hub/pool/queue.go:126-147].
- The host's idle timer only checks whether a sandbox turn is active. It sends no activity sample
  [scripts/banneret/pool/sandbox.py:69-73, 226-234] [docs/banneret/pool-host.md:87-88].
- A reboot is detected by a changed `boot_id`; the booking ends with `host_restarted`
  [scripts/banneret/pool/banneret:78] [scripts/banneret/pool/sandbox.py:203-204].
- With `queue_policy`, queue place counts waiting bookings of the same size on the host. The wait estimate
  is `(place − 1) × time_limit` with a finite running limit, or null without one.

### Quota and host pressure display

| Reading                                                               | Who sees it                                           | Where it comes from                            | Source                                                                                                      |
| --------------------------------------------------------------------- | ----------------------------------------------------- | ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Host pressure: CPU some, I/O some, memory full, 60 s PSI; "Host busy" | everyone with `hub.pool`                              | host report `contention`                       | [apps/web/src/banneret/PoolPage.tsx:57-76] [scripts/banneret/pool/facts.py:49-55]                           |
| Free sandbox slots, capacity                                          | everyone with `hub.pool`                              | report and effective policy                    | [apps/web/src/banneret/PoolPage.tsx:52-61]                                                                  |
| Storage quota and inode bars                                          | the seat's owner only                                 | host report seat row, filtered by person       | [apps/web/src/banneret/PoolPage.tsx:78-83] [relay internal/hub/pool/store.go:102-108]                       |
| Memory, CPU throttling, PIDs, slice pressure                          | the seat's owner only, over a direct link to the seat | the seat's own Hub reads its cgroup every 15 s | [apps/web/src/banneret/ui/MachineResources.tsx] [apps/server/src/banneret/resources/OwnCgroup.ts]           |
| Host memory available, pool memory used, host pressure chip           | the owner, beside their own machine                   | the direct reading, else report `contention`   | [apps/web/src/banneret/ui/machineResources.logic.ts] [apps/server/src/banneret/resources/MachineReading.ts] |

- Host "busy" is set when memory full, CPU some or I/O some `avg60` exceeds its threshold
  [scripts/banneret/pool/facts.py:53-55].
- Seat warning flags: disk or inodes at the quota threshold; memory at its threshold or a new OOM kill; PIDs at
  threshold; CPU throttled share over 5 minutes above threshold; slice pressure above threshold
  [scripts/banneret/pool/facts.py:57-85].
- CPU throttling needs a 5-minute window. A counter reset, slice change or a gap over 5 minutes restarts it.
  Samples live in memory only [relay-v1/README.md:1846-1854] [scripts/banneret/pool/facts.py:63-74].
- A missing source shows "Not measured" (`notMeasured: missing_files`, `macos`, `windows`)
  [relay-v1/README.md:1835-1837]. On a Windows machine's own reading it shows "Not available on Windows".
- A shared machine's own Hub (one with `BANNERET_POOL_HOST_ID`) reads its pool's warnings every 5 minutes and judges
  its sidebar warning and Machines dialog by them: memory full, CPU some and I/O some `avg60` against `host_busy`
  instead of upstream's levels, and disk also at `quota_percent`
  [apps/server/src/banneret/resources/CompanyThresholds.ts] [apps/server/src/banneret/resources/CompanyThresholdsWatch.ts].
  If the relay cannot be read, the last warnings read stay. The seat's other limits warn in the dialog only.

The Pool card and the machine resource summary fall back to the reporting host's seat warnings,
shown only to the person the seat belongs to, for memory, OOM kills, CPU throttling, process limits
and pressure. A direct seat reading takes precedence for each measured resource.
[apps/web/src/banneret/ui/MachineResources.tsx] [apps/web/src/banneret/PoolPage.tsx]

## Interactions

**Relay endpoints** (all under `/relay/v1/pool`) [relay internal/hub/enrolment/pool.go:114-175] [relay-v1/openapi.yaml:363-680]:

| Method and path                                                                    | Caller              | Body / reply shape                                                                                    |
| ---------------------------------------------------------------------------------- | ------------------- | ----------------------------------------------------------------------------------------------------- |
| `POST /hosts/enroll/start`, `/hosts/enroll/poll`                                   | host key            | enrolment start and poll                                                                              |
| `POST /hosts/facts`                                                                | host                | `PoolHostFacts` → `PoolPolicy` + `directives`                                                         |
| `POST /hosts/next`                                                                 | host                | `PoolNextRequest` → `{offer, directives}`                                                             |
| `POST /sandboxes/{id}/state`                                                       | host                | `PoolStateUpdate`                                                                                     |
| `GET /`                                                                            | person              | Pool view: `hosts`, `me.workspaces`, `sandboxes`, `bookings` [relay internal/hub/pool/view.go:28-101] |
| `POST /workspaces`                                                                 | person              | `PoolWorkspaceRequest`                                                                                |
| `POST /sandboxes`, `GET` / `DELETE /sandboxes/{id}`, `POST /sandboxes/{id}/extend` | person (owner only) | `PoolSandboxRequest` → `PoolSandbox`                                                                  |
| `GET` / `POST /founder`                                                            | pool administrator  | `PoolFounderAction` → `PoolFounderView`                                                               |

Errors include 403 `forbidden`, 403 `not_offered` (unavailable host, workspace, size or image), 404
`not_found`, 409 `stale_offer`, 409 `pool_limit_reached`, 400 `malformed` [relay internal/hub/enrolment/pool.go:27-67].

**Other parts.**

- **Take, "A new sandbox".** Take opens a hand-off to the person's orchestrator before any claim. The sandbox
  thread claims when the booking runs [docs/banneret/enterprise.md:154]. Lease rules are in
  [tasks and leases](tasks-and-leases.md).
- **Board card menu.** "Launch a sandbox" opens `/pool?taskId=…` [apps/web/src/banneret/BoardCardMenu.tsx:85-93].
- **Agent tools.** A request with `taskId` records a watch in `sandbox-handoffs/`; every 10 s the requesting
  thread gets a message on `starting`, `running`, near expiry and closed. If the watch cannot be
  written, the booking is cancelled [apps/server/src/banneret/agents/handlers.ts]
  [apps/server/src/banneret/agents/SandboxHandoff.ts].
- **Company sentences.** The Hub's message is the booking receipt, followed by the company's sentence for that
  step. `workflow.sandboxHandoff` sets the sentences, including the ones in the task prompts and the join page,
  and how long before the end the near-expiry message goes out
  ([contract](../../banneret/relay-v1/README.md#sandbox-hand-off)). The Hub holds neither: a relay that serves no
  `sandboxHandoff` gets the receipt alone and no near-expiry message. The default template pack sets both
  [docs/banneret/template-pack/workflow.json].
- **Releasing a sandbox claim.** It needs a note and the booking ID. Any release reason works, including `done`,
  and `free to continue` follows the reason's default unless the caller sets it.
- **Machines.** A seat Hub with `BANNERET_POOL_HOST_ID` reports `poolHostId`, so the desktop matches the host's
  pressure to that machine [apps/server/src/banneret/relay/Enrolment.ts:275-277] [relay-v1/README.md:1844].
  See [machines and environments](machines-and-environments.md); disk lines and worktree cleanup live there.
- **File transfer.** A Hub with `BANNERET_POOL_HOST_ID` runs on a machine the company provides. There the host
  company's `workspaceFileTransfer` lock covers every file: uploads, downloads, what the asset route serves, the
  text `projects.readFile` returns, content search, diffs, the file text in a thread's timeline and the MCP tools
  below [apps/server/src/banneret/files/transferAccess.ts] [apps/server/src/banneret/files/assetFileAccess.ts]. A
  person's own machine never applies it.

  The lock covers what the Hub itself sends: to a client, and from its MCP tools to an agent or an outside MCP
  client. It does not stop a terminal or an agent on the machine from reading a file with its own tools and
  showing or sending its text; keeping them away from files is the sandbox's job.

  The host company is the one joined company whose relay lists this host in `GET /pool`; a host listed as
  `personal` does not count. If none or several do, every file is refused. The Hub keeps a relay's answer for
  5 minutes and keeps the last one while the relay cannot be read, retrying after 30 seconds. After a restart it
  refuses until it has read one [apps/server/src/banneret/Features.ts].

  A file also needs what its own workspace asks:

  | The file belongs to                 | Uploads and downloads also need                    | Previews and text reads also need |
  | ----------------------------------- | -------------------------------------------------- | --------------------------------- |
  | A company project                   | that company's lock and the person's switch for it | the same                          |
  | A Default, Personal or Solo project | the person's switch                                | nothing                           |
  | No project                          | nothing                                            | nothing                           |
  | Two workspaces, or an unclear owner | refused                                            | refused if a company may own it   |

  A file has no project when it sits outside every project folder, tracked folder and attributed worktree. A
  locked file answers differently from a missing one: the asset route sends 403 with
  `{"reason": "company_locked"}`, `projects.readFile` fails with `company_locked`, and the upload and download
  routes send 403.

  Search and diffs are refused whole, never filtered, when one file they could show is locked:

  | Request                                               | Refused when a file is locked in                   |
  | ----------------------------------------------------- | -------------------------------------------------- |
  | `projects.searchContents`                             | the searched folder, or behind a link that matched |
  | `review.getDiffPreview`, `review.getDiffFileContents` | the repository that holds the folder               |
  | Turn and full-thread diffs                            | any repository the thread's checkpoints cover      |
  | Pull request diff and file contents, from a client    | the checkout the pull request is read through      |

  Each answers with the reason `company_locked` [apps/server/src/banneret/files/pullRequestTextAccess.ts].

  A thread's timeline is not refused: its rows arrive without the file text, so the conversation stays readable
  [apps/server/src/banneret/files/timelineTextAccess.ts]. The lock is asked about the thread's repository, for
  the app, a linked environment and a guest alike: live updates, history, one item's detail, the transcript
  export and an image a tool returned.

  | In the timeline                              | While locked                              |
  | -------------------------------------------- | ----------------------------------------- |
  | A file change                                | the file's name and line counts, no diff  |
  | A command                                    | the command line; its output says why not |
  | A file search                                | the matched files, no matching lines      |
  | Another tool's call                          | no result, and no multi-line argument     |
  | A command, monitor or background task notice | its summary, no output                    |

  A command's live output sends one line that says it is locked. An open subscription follows the lock from its
  next update; live output that is already running keeps going until it is opened again.

  MCP tools refuse whole in the same way. The error's message starts with `company_locked:`, because not every
  tool's failed reply carries the code [apps/server/src/banneret/files/mcpTextAccess.ts]:

  | MCP tool                          | Refused when a file is locked in                   |
  | --------------------------------- | -------------------------------------------------- |
  | `pull_request_read` with the diff | the repository of the thread's checkout            |
  | `read_pull_request_guide`         | the repository of the checkout it is read through  |
  | `t3_thread_read`                  | the thread's repository, if the page has file text |
  | `banneret_kb_search`              | any knowledge folder                               |
  | `banneret_memory_read` of a file  | that file                                          |
  | `html_preview`, `html_render`     | the page file or an image it names                 |

  A page of thread history has file text when it holds a file change, a command, a file search or another tool's
  call. Messages, replies, plans and errors stay readable, as does `t3_thread_search`, which matches only
  messages. A linked environment that follows a task which failed on a locked machine gets the task's last reply
  instead of its error.

  An outside MCP client, signed in with a pairing code or linked from another environment, can call
  `t3_thread_read` and `read_pull_request_guide`. The other tools in the table need a thread's own agent.

- **Needs you.** Seat requests appear as `workspace_request` items. See [Today and Needs you](today-and-needs-you.md).
- **Office.** Desk details show the same resource summary [apps/web/src/banneret/offices/DeskDetails.tsx:48].
- **Company personas** may launch sandboxes on shared machines; see [orchestrators](orchestrators.md).

## Mechanism and shipped defaults

The example `pool-config.json` supplies the shipped Pool settings. The workflow supplies queue defaults
when enabled. An explicit workflow can leave queue limits unset. Resource warning defaults also live in
the app server [apps/server/src/banneret/resources/OwnCgroup.ts:11-18].

| Setting or rule                                                                                                    | Kind                            | Shipped value                                                                                                                      | Where it is set                               | Source                                                                               |
| ------------------------------------------------------------------------------------------------------------------ | ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------ |
| `pool.enabled`                                                                                                     | mechanism                       | example `false`; section off unless set                                                                                            | relay config                                  | [relay-v1/README.md:1816-1817]                                                       |
| Queue order: first come, first served per host and size                                                            | mechanism                       | fixed                                                                                                                              | relay                                         | [relay internal/hub/pool/queue.go:192]                                               |
| Host switches (`workspaces`, `showNames`)                                                                          | mechanism                       | default host example sets both on; sandbox-only template sets both off                                                             | host file and relay config                    | [template pack](../../banneret/template-pack/README.md)                              |
| Host ceilings (`workspaceLimits.max`, `each.{cpu,memory_floor,memory_max,disk,tasks}`, `sandbox_slots`)            | mechanism                       | example host: 4 seats; 4 CPU, 1G/16G, 60G, 4096 tasks; 3 small + 1 large                                                           | host file and relay config; effective = lower | [examples/pool-config.json] [relay internal/hub/pool/config.go:112-130]              |
| `pool.sandboxes.default_control`                                                                                   | default (policy)                | unset, so inside where the host offers it                                                                                          | relay config; a person's saved mode wins      | [Contract](../../banneret/relay-v1/README.md#sandbox-control-mode)                   |
| Sign-ins only from an account that is one person's                                                                 | safety                          | on                                                                                                                                 | host code                                     | [sandbox.py](../../../scripts/banneret/pool/sandbox.py)                              |
| Sandbox sizes                                                                                                      | mechanism; open name map        | small 2 CPU/4G/10G; large 4 CPU/8G/20G                                                                                             | relay config, host file caps                  | [examples/pool-config.json]                                                          |
| `time_limit`                                                                                                       | default (policy)                | `2h`                                                                                                                               | relay config, capped by `runner.time_limit`   | [examples/pool-config.json] [Host guide](../../banneret/pool-host.md#sandbox-runner) |
| `idle_limit`                                                                                                       | default (policy)                | `20m`                                                                                                                              | relay config, capped by `runner.idle_limit`   | [Host guide](../../banneret/pool-host.md#sandbox-runner)                             |
| `extension`, `extend`                                                                                              | default (policy)                | `never`, no step                                                                                                                   | relay config                                  | [Example](../../banneret/relay-v1/examples/pool-config.json)                         |
| `per_person.running` / `waiting`                                                                                   | default (policy)                | 1 / 1                                                                                                                              | relay config                                  | [examples/pool-config.json]                                                          |
| Approved images                                                                                                    | mechanism                       | digest list; host keeps its own digest map                                                                                         | relay config, host `runner.images`            | [docs/banneret/pool-host.md:81-82]                                                   |
| Warning thresholds                                                                                                 | default                         | quota 85 %, memory 80 %, CPU throttled 20 %, PIDs 80 %, pressure CPU 40 / memory 10 / I/O 10, busy memory-full 2 / I/O 20 / CPU 50 | relay config `warnings`                       | [examples/pool-config.json]                                                          |
| `wait_limit`                                                                                                       | default (policy)                | `2h`                                                                                                                               | relay config                                  | [Example](../../banneret/relay-v1/examples/pool-config.json)                         |
| Offer deadline                                                                                                     | mechanism timer                 | 60 s                                                                                                                               | relay code                                    | [relay internal/hub/pool/queue.go:207]                                               |
| Host reporting window                                                                                              | mechanism timer                 | 2 min                                                                                                                              | relay code                                    | [relay internal/hub/pool/queue.go:170]                                               |
| Ended booking kept                                                                                                 | mechanism timer                 | 7 days                                                                                                                             | relay code                                    | [relay internal/hub/pool/queue.go:50]                                                |
| Startup window                                                                                                     | mechanism timer                 | 180 s                                                                                                                              | host code                                     | [scripts/banneret/pool/sandbox.py:142]                                               |
| Report interval                                                                                                    | mechanism timer                 | 30 s                                                                                                                               | host code                                     | [scripts/banneret/pool/banneret:130]                                                 |
| Host verifies signature, host, size, image, ceilings before running                                                | safety                          | on                                                                                                                                 | host code                                     | [scripts/banneret/pool/sandbox.py:92-121]                                            |
| Near-expiry notice before a booking ends                                                                           | default (policy)                | template pack: 120 s                                                                                                               | `workflow.sandboxHandoff`                     | [docs/banneret/template-pack/workflow.json]                                          |
| Sandbox hand-off sentences                                                                                         | default (policy)                | template pack                                                                                                                      | `workflow.sandboxHandoff`                     | [docs/banneret/template-pack/workflow.json]                                          |
| Seat ceilings never above the host file                                                                            | safety                          | on                                                                                                                                 | host code                                     | [scripts/banneret/pool/provision.py:57-75]                                           |
| Sandbox: gVisor runtime, no capabilities, read-only sign-in mounts only the booking person can read, loopback port | safety                          | on                                                                                                                                 | host code                                     | [scripts/banneret/pool/sandbox.py:53-59]                                             |
| No human activity in reports; quotas only to the person they belong to                                             | fixed rule                      | on                                                                                                                                 | host and relay code                           | [relay-v1/README.md:1840-1842] [relay internal/hub/pool/store.go:102-108]            |
| Seat port range 20000–29999, UID 1000–59999, login `[a-z][a-z0-9_]{0,24}`                                          | default, hard-coded (Known gap) | fixed                                                                                                                              | host code                                     | [scripts/banneret/pool/provision.py:79-87]                                           |
| Paths `/srv/banneret-data`, `/srv/banneret-homes`, `/var/lib/banneret-pool`, `/etc/banneret-pool.json`             | default, hard-coded (Known gap) | fixed                                                                                                                              | host code                                     | [scripts/banneret/pool/provision.py:10-12] [scripts/banneret/pool/banneret:55, 63]   |

Host-wide protection (system slices, oomd, protecting SSH and the relay under load) is not part of the
product. The kit sets only per-seat and per-sandbox limits. A company's own host profile is its own choice.

## Known gaps

- The external relay does not serve `workflow.sandboxHandoff` yet, so its companies get booking receipts without
  the procedure sentences or the near-expiry message →
  [PRD-POOL-sandbox-release-neutral](../prd/PRD-POOL-sandbox-release-neutral.md).

- The external relay still checks the Founder template and `hub.pool` for pool administration.
  [relay internal/hub/enrolment/pool.go:87] [relay internal/hub/enrolment/needs.go:169]
- The Pool card shows only holder and waiting counts. With `showNames` on, the relay also sends person IDs and
  no page lists them, although the host setting reads **Show holder and queue names**
  [apps/web/src/banneret/PoolPage.tsx:101-104] [apps/web/src/banneret/PoolFounderPage.tsx:27] → no PRD.
- No host report produces the `active` or `suspended` seat state, and nothing suspends a seat → open point in
  [PRD-POOL-seat-removal](../prd/PRD-POOL-seat-removal.md).
- Sign-ins in a sandbox on a personal host have not run on a real host, and Cursor's is not copied →
  [PRD-POOL-sandbox-sign-ins](../prd/PRD-POOL-sandbox-sign-ins.md) P3.
- In a narrow window the outside chat's header cuts its second line short, which can cut the connection sentence →
  [PRD-POOL-sandbox-sign-ins](../prd/PRD-POOL-sandbox-sign-ins.md) O12.
- A running booking on a silent host, or after a relay store wipe, can hold a slot → no PRD.
- Seat port range, UID range and host paths are fixed in the host kit → no PRD.

## Decisions

- [POOL-01 The relay records, the host enforces](../decisions/POOL-01-relay-records-host-enforces.md)
- [POOL-02 Seats and on-request sandboxes on shared machines](../decisions/POOL-02-seats-and-sandboxes.md), amended for personal machines and outside control mode
