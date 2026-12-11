# Join a Linux pool host

The host kit uses a dedicated ext4 data disk, XFS project quotas, cgroup v2 and systemd.
Run these commands from a root administrator shell on the approved shared machine.
The kit has its own executable under /opt so the member's Banneret Hub launcher stays available.
Each subcommand previews its action by default. Add `--apply` to execute it.

1. Install the distro packages for Python 3, python3-cryptography, xfsprogs, curl, util-linux and acl.
   From the repository root install the kit and configure its host ID, installed Hub version,
   relay origin, local capacity and initial warning thresholds. For example, using jq and
   the example configuration for the host named dev:

   ```sh
   install -d /opt/banneret-pool
   install -m 755 scripts/banneret/pool/banneret /opt/banneret-pool/
   install -m 644 scripts/banneret/pool/{facts,provision,relay,sandbox,sandbox_network,personal_pool,outside_control,outside_endpoint,outside_proof,throwaway}.py /opt/banneret-pool/
   install -m 644 scripts/banneret/pool/outside_tool.mjs /opt/banneret-pool/
   install -m 644 scripts/banneret/pool/banneret-pool.service /etc/systemd/system/
   jq --arg origin https://relay.example.org --arg host dev --arg version 0.1.1300 \
     --arg filesystemUuid "$(uuidgen)" \
     '{origin:$origin,hubVersion:$version,filesystemUuid:$filesystemUuid,limits:(.hosts[]|select(.id==$host)),sizes:.sandboxes.sizes,warnings}' \
     docs/banneret/relay-v1/examples/pool-config.json > /etc/banneret-pool.json
   cd /opt/banneret-pool
   ```

   The host file and relay configuration must both set `workspaces: "on"` to offer seats, and both must set
   `showNames: "on"` to include person IDs in the relay's holder and queue lists. The Pool page shows
   counts. The
   [sandbox-only host template](template-pack/pool-host-sandboxes-only.json) leaves seats and names off
   and requests no-seat bookings.
   Seat ceilings go under `workspaceLimits`. Add sandbox names to `sizes` and give each name its own
   `sandbox_slots` limit. A host offers a size only when it also appears in the relay's size map and both sides
   allow slots for it.

2. Mount the dedicated ext4 data volume at /srv/banneret-data and configure that volume to mount at boot.
   Choose an image size that fits its available space. For a 256 GiB image:

   ```sh
   ./banneret pool filesystem 256G
   ./banneret pool filesystem 256G --apply
   ```

   Set a unique `filesystemUuid` in the root-controlled host file before the first format, and keep it on later runs. Use `uuidgen` from `uuid-runtime` to generate it. When adopting an existing pool volume, confirm its provenance and record its current XFS UUID. The command probes the backing file before mounting and refuses a mismatched UUID. Creating a fresh image requires typing `FORMAT` or passing `--yes-format` together with `--apply`.

   For boot persistence, have a systemd oneshot run the same `pool filesystem SIZE --apply` command with `RequiresMountsFor=/srv/banneret-data` and order the Pool service after that unit. Use the UUID-checking command at boot so a swapped backing image is refused. Format the image from the administrator terminal before enabling the unit.

3. Run `./banneret pool join --apply`. Give the displayed pairing URL and code to the
   founder. In the company workspace the founder opens **Offer a machine**, matches the pairing ID
   from the URL, and enters the code. The command polls until confirmation and saves the host credential in
   /var/lib/banneret-pool. An interrupted join resumes with the same key.

4. Run `./banneret pool agent --once --apply` and inspect /var/lib/banneret-pool/policy.json.
   Then run `systemctl daemon-reload` and `systemctl enable --now banneret-pool.service`.
   The agent sends full snapshots every 30 seconds. Host memory totals come from
   /proc/meminfo and user.slice. A workspace row contains quota meters and warning flags.
   The agent advertises zero free sandbox slots until the sandbox runner is configured.

5. After the founder approves a workspace request, install the verified Banneret Hub runtime for this host's architecture
   in a root-owned directory under /opt and link its executable (t3 in the release archive)
   as /usr/local/bin/banneret. Verify that an ordinary account can run its --version command.
   Reserve an unused login, UID and loopback TCP port in the site's seat range (20000 to 29999).
   Keep these ports reserved for seat services. Each seat slice can bind only its own
   TCP port within this range. Other ports remain available for member development servers.
   The founder can enter these values beside the approved request to display your exact command.
   For example, run `./banneret pool seat p_alice alice 24001 24101`, then
   `./banneret pool seat p_alice alice 24001 24101 --apply`. The UID doubles as the project number
   on this dedicated image. The command applies the returned workspace ceilings, including
   the disk hard limit, creates the OS account, and starts banneret-seat-24001.service in user-24001.slice.
   The service has the member's UID, home and relay identity. Its poolHostId is the
   host ID from the policy. Check the unit with `systemctl status banneret-seat-24001.service`.
   Once it starts, the next host report publishes the seat as ready to join.
   To let seats take a persona's duty runs, set `"seat_duty_loop": true` in the host file before
   running the seat command. It is off by default, because a duty run starts agent work on the
   member's provider usage without asking. For a seat that already runs, run its seat command
   again and then `systemctl restart banneret-seat-24001.service`.
   When the relay asks for it, the report also names the machine each seat joined as.
   Give the member their SSH login, host address and assigned port. The member signs
   into Claude, Codex and Banneret Hub from their own account.

## Remove a seat

Keep the pool service running, then preview and apply with the person's relay ID:

```sh
./banneret pool seat-remove p_alice
./banneret pool seat-remove p_alice --apply
```

The command waits for the pool service to end the seat's sandboxes, then stops and disables the seat
service, locks and expires the account, removes the seat's unit and limits, and revokes the machine the
seat's Hub joined with. The next host report no longer lists the seat. Other seats are left alone.

The home stays, readable only by the locked account. To delete it and its quota project, add `--purge`:

```sh
./banneret pool seat-remove p_alice --purge --apply
```

Running the command again is safe, and finishes a removal that stopped part way. If the relay cannot be
reached, the seat is already locked: run the command again later. The home is purged only after the
machine is revoked. You can also revoke it on the company's Machines page and then rerun.

If the seat's Hub joined a relay at an address other than the one in the host file, the command stops
and names the saved join file. Check that machine on the Machines page, delete the file, and rerun.

The login and UID stay reserved by the locked account. To give the same person a seat again, use a new
login and UID.

To exercise the kit in a checkout, install workspace dependencies and run
`/usr/bin/python3 scripts/banneret/pool/test_pool.py`. The tests inject the OS command runner,
use temporary Linux fixture trees and enrol against the loopback fake relay.

## Personal Pool with no company

Install the same host kit under `/opt/banneret-pool` on the owner's Linux machine. Put the owner-controlled host file at `~/.config/banneret-pool/host.json`. Use the same `limits`, `sizes`, `warnings` and `runner` sections as a pool host. Set finite `runner.time_limit` and `runner.idle_limit`, and load the configured image digests into the owner's rootless Podman store. The host needs no relay origin, company enrolment or seat account.

From that owner's terminal run `/opt/banneret-pool/banneret pool local run --apply` and leave the runner active. In the Hub's Default workspace open **Settings → Environments → Personal host → Register personal host**. Use **Pool** to book. To allow extra network destinations, choose **Pool → Edit** beside the host's network summary. The saved addresses apply to new personal bookings on that machine. With `runner.sign_ins` set, a sandbox on this machine gets a [read-only copy of each sign-in](#personal-sign-ins). Book **From this machine** to keep sign-ins out of the sandbox.

## Sandbox runner

Enable the runner only on a host validated by the M5 runtime spike. Install
`sandbox.py` alongside the agent. Each participating member needs a provisioned
seat, a running systemd user manager, rootless Podman with runsc, subordinate UID
and GID ranges, and a quota-capable container store inside their own home.
Preload the approved image by digest into each participating member's store.
It must contain the Banneret Hub executable and Node with node:sqlite support.

In the root-owned host config, set `runner.images` to a map from approved SHA-256
digests to fully qualified repository names. With `queue_policy` enabled, the agent
reads the run and idle limits from the relay and caps them with `runner.time_limit`
and `runner.idle_limit` when the host sets those values. Without that flag, set
both values in the host file. The agent checks the
signed request against that local image map. It uses the member's systemd user
manager to run the container and publishes the Hub on a loopback port. Each
booking has its own writable container layer. A booking whose signed request sets
`dutyRuns: true` starts its Hub with the persona duty loop on, with inside control only.

Set `runner.sign_ins` to the [example provider directory map](template-pack/pool-runner-sign-ins.json)
for Claude, Codex and Cursor. Each value is a path relative to the booking person's home directory.
Replace the map to use different directories or set it to `{}` to skip mounts. The host checks
that each source is a directory owned by that account inside its home and skips symlinked or
missing sources. It pins the opened directories behind root-owned bind mounts under
`/run/banneret-pool-mounts`. Only the booking account can traverse its mount directory.
The host checks the container ID, image and read-only mounts against the recorded source device
and inode before launch and on recovery. A mismatch ends the booking and removes the container
and its staging mounts. It points each provider at the mounted directory through its usual
environment variable. The sandbox cannot refresh a sign-in
by writing to the mount. When the relay enables `missing_sign_ins`, the booking person sees which sign-ins
were unavailable on the Booking card. Sign in from that person's account on the host before booking
again.

With relay support for sandbox control, `runner.control` lists the allowed modes. An omitted
list allows inside and outside. The host checks both its own list and the policy in the relay's
reply before it starts a container. Outside bookings never add sign-in mounts or inherit
host proxy environment variables. Their sandbox Hub refuses provider turns.

To offer outside bookings, configure `runner.outside_endpoint` with one `bind` address
on the private network, a `port`, and the HTTPS `origin` the owner's Hub reaches. Set
`certificate` and `key` to absolute root-controlled PEM paths. The endpoint uses the
certificate's leaf SHA-256 pin alongside ordinary TLS validation. Keep the key readable
only by root. The host advertises its endpoint only while its listener is active.

The signed booking supplies the enrolled requester key. The endpoint verifies a signed,
one-use request before issuing a fresh challenge tied to the booking, requester, running
sandbox and TLS certificate. It checks the response and probes the matching live container
through its isolated runtime. A connection proof applies to the booking's requesting machine.
The listener closes idle connections and applies a separate deadline to the entire connection,
including TLS negotiation.

Set `runner.noSeatBookings` to `"on"` to allow a separate account for an outside booking
when the person has no seat or mapped account. The relay's switch for the host must also be on.
Set `runner.throwaway.uids` to a dedicated inclusive range within 60000–99999 that has
never been used for any other account. Set `runner.throwaway.subids` to a separate inclusive
range reserved for throwaway subordinate user and group IDs. The runner reserves 65,536
consecutive IDs for each account and excludes active ranges for other accounts. Keep this
range separate from the system's automatic subordinate ID allocation. Set `runner.throwaway.tasks` to a map of sandbox sizes
to positive task ceilings. Set `runner.throwaway.image_store` to a root-controlled, readable
Podman overlay image store preloaded with the approved digests. Podman adds it as a read-only
store alongside the booking's private writable store. The host never pulls an image.

Keep the owner-only host state directory on durable storage. The host records every allocated
UID and subordinate range and reserves them permanently. It uses the UID’s own user manager, subordinate ID ranges,
and XFS project quota. Cleanup removes the account only after verified container removal.
Cleanup checks both the account and its subordinate IDs for processes and for files in the
homes filesystem and temporary directories. If cleanup stops early, the slot stays reserved until the host administrator retries it.

The idle timer uses only the presence of an active sandbox turn. It sends no
activity sample to the relay. A cleanup failure reserves the slot for inspection.

From the member's SSH login, find the container with
`podman ps --filter label=banneret.sandbox=SANDBOX_ID`. Use
`podman port CONTAINER 3793/tcp` to find the host loopback port. Forward
desktop port 3793 to that host port, then run `podman exec CONTAINER banneret pair`
and open its link on the desktop. Join the sandbox environment to the same
company and sign in as the requesting member during the three-minute startup
window. The Pool card shows its machine ID when enrolment completes.

For members without managed workspace seats, set `runner.accounts` to a map
from relay person IDs to their dedicated OS logins on this host. Sign-ins use that account's home.
When sign-in mounts are configured, an account shared by two people cannot start a booking. A removed seat
still counts as its person's, and a running booking ends if its account gains a second person. Never move a
mapped account to someone else: its home may still hold the earlier person's sign-ins.
After correcting
a cleanup failure, stop the agent and run `banneret pool cleanup SANDBOX_ID
OFFER_ID --apply` using the kit executable. Restart the agent. Cleanup verifies
container removal before releasing the slot.

## Verify live outside chat on a fixture host

Outside tools default to off on the runner and in the owner's Hub. Use the dedicated
Linux fixture and pinned image from [Pool host setup (#491)](https://github.com/CoreosG/banneret-hub/pull/491).
Install the #491 host setup and integration scripts alongside `host-outside-proof`
and `outside_tool.mjs` from the Hub checkout. Set `runner.outside_tools` to `"attended"`
on the fixture host. This mode accepts only a signed request to list the sandbox
workspace root. Leave the Hub's live-chat switch off.

Run the proof as fixture administrator from a terminal. Confirm the temporary device
for a person who has no seat or mapped account. Pair and enroll the fresh sandbox as the
same person using the host-integration pairing instructions. Supply `--ca-file` when the
endpoint's certificate uses a private fixture CA.

```sh
sudo scripts/banneret/pool/host-outside-proof --run --origin "$POOL_FIXTURE_RELAY" \
  --host "$POOL_SHARED_HOST" --sandbox-size "$POOL_SANDBOX_SIZE" --size "$POOL_SIZE" \
  --image "$POOL_IMAGE" --hub-version "$POOL_HUB_VERSION" --evidence "$POOL_OUTSIDE_PROOF"
```

The script verifies the enrolled container and throwaway account, runs the signed tool over
the advertised private TLS endpoint, rejects a changed request and a replay, and checks
cleanup. It signs the record with the pool host's enrolled Ed25519 key after those checks
pass. It prints a JSON trust record with the host ID, relay origin, attended run ID and
host public key. Compare the public key with the key enrolled by the selected host before
installing that JSON on Hub.

Once the proof has been recorded and reviewed, install the signed record and trust JSON
in root-owned paths on Hub. Give the non-root Hub service read-only access. The files and
their parent directories must have no symlinks or write access for the Hub account.
Configure `BANNERET_OUTSIDE_CHAT=on`, the absolute `BANNERET_OUTSIDE_CHAT_PROOF` path to
the signed record, and `BANNERET_OUTSIDE_CHAT_TRUST` to the trust JSON. The running Hub
version must match the signed version.

On the selected pool host, set `runner.outside_tools: "on"`,
`runner.outside_tools_proof` to the root-controlled signed record, and
`runner.outside_tools_run` to the exact attended run ID. The host re-reads the record for
each tool call. Remove the proof to close live access without restarting either service.
Each call obtains and consumes a fresh challenge. No session token is issued. A future token must be bound to the TLS exporter and verified on
the same TLS connection.

## Personal Linux runner

The personal runner uses the machine owner's existing OS account, systemd user runtime directory, and
rootless Podman store inside their home. Preload the approved image by digest into that store. The runner
requires runsc and the same quota-capable storage as a shared runner.

Install `sandbox_network.py` alongside `sandbox.py`. The personal runner needs Podman's Netavark bridge backend, rootless networking, `ip` and `nft`. Verify that the account has subordinate UID and GID ranges and that Podman can assign a separate range to each booking with `--userns=auto`. Containers using all of the account's subordinate IDs can leave no range for a booking.

Check that the rootless store can enforce the booking's writable-layer quota on its backing filesystem. Rootless support alone does not provide that quota. Check that the user's systemd manager delegates the CPU and memory controllers on cgroup v2. Verify both limits with the same rootless store and runtime used to run bookings.

The host file uses the same `origin`, `limits`, `sizes`, `warnings` and `runner` as a shared host file.
The runner reads its host ID from the personal host credential and sets `workspaces` and `showNames` off.
Set the file to be writable by its owner only, and omit `runner.accounts`. The owner controls the machine
that enforces these ceilings.

After the personal host is registered, run `./banneret pool agent --personal HOST_FILE --apply` from the
owner's account. Use the same `--personal HOST_FILE` argument on `pool cleanup` for a quarantined booking.
The existing Pool lifecycle manages starting, running, ending and verified cleanup. It removes the
booking's container and storage layer and leaves the owner's account and preloaded image available.

Every personal sandbox uses a separate rootless Podman user namespace and bridge. The runner installs and verifies an nftables policy before start. New connections to the host, private networks, tailnet address ranges and other non-default host routes are blocked. The runner removes Podman's host aliases and uses public DNS. To permit a specific routed subnet, add its CIDR to `runner.network_allow`. Use the narrowest range you need. A change to the host routes ends the booking so the next booking starts with a fresh policy.

Real host acceptance 2 and 8 need real host verification. Run a booking as the owner and verify it reaches `running`. Verify cancel, run expiry and idle expiry each remove the container and release its slot. Also verify the firewall blocks LAN and tailnet connections and that the configured exception only opens its listed subnet.

### Personal sign-ins

A personal sandbox gets a copy of each sign-in, because rootless Podman cannot mount the owner's folder into the sandbox's separate user namespace. From each folder in `runner.sign_ins`, the runner copies one file: `.credentials.json` for Claude and `auth.json` for Codex. A personal sandbox gets no Cursor sign-in yet, and the booking card lists it as missing. The copy sits in an owner-only folder under `/run/user/UID` and is mounted read-only. Nothing else in the folder reaches the sandbox, and the sandbox never runs under the owner's user ID.

The folder and the file must belong to the owner, and neither may be a symlink. A missing file, or one over 1 MiB, shows as a missing sign-in on the booking card. The copy is taken when the sandbox starts, so a sign-in refreshed on the host reaches the next booking. Replacing the sign-in folder ends the booking. Cleanup deletes the copy.
