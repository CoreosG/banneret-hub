# Prepare a Linux Pool host

Use this checklist on a dedicated Linux fixture machine. The setup command uses the existing Pool filesystem provisioner. It installs missing tools from configured APT repositories, mounts the XFS quota filesystem, and publishes a local fixture image. It leaves Hub enrolment, Pool policy and service activation to the [Pool host guide](../../../docs/banneret/pool-host.md).

## Before setup

- [ ] Use a Debian or Ubuntu host booted with systemd and cgroup v2. Mount a dedicated ext4 data volume at `/srv/banneret-data`. Budget space for the XFS image, the expanded fixture graph and a temporary copy of the archive. Keep spare space on the data volume.
- [ ] Have Python 3, `python3-cryptography` and `util-linux` installed for the Pool kit. Make `podman`, `conmon`, `runsc`, `fuse-overlayfs`, `uidmap`, `slirp4netns`, `netavark`, `nftables`, `iproute2`, `xfsprogs` and `acl` available through your host's signed package sources. For `runsc`, use the official gVisor APT repository if your distro needs it. [gVisor installation](https://gvisor.dev/docs/user_guide/install/)
- [ ] Obtain an approved, single-platform OCI archive tagged with the fully qualified fixture repository. Record the image manifest SHA-256 and the archive SHA-256 separately. Use an image with the Banneret Hub executable, Node with `node:sqlite` support and an empty Hub data directory. Build the image without credentials or private data. The unpacked fixture's files are readable by local accounts. [Podman storage configuration](https://github.com/containers/storage/blob/main/storage.conf)

## Set up the host

1. In an administrator shell, set `POOL_SIZE` to the required GiB size, such as `64G`, `POOL_IMAGE` to `registry/repository@sha256:…`, `POOL_ARCHIVE` to the local archive path and `POOL_ARCHIVE_SHA` to its approved SHA-256.
2. Run the first command to see the plan. Run the second when ready to change the fixture host. A subsequent `--check` is read-only and returns 1 for missing prerequisites. A repeated `--apply` reuses a matching mount and existing verified store.

   ```sh
   scripts/banneret/pool/host-setup --size "$POOL_SIZE" --image "$POOL_IMAGE"
   sudo scripts/banneret/pool/host-setup --size "$POOL_SIZE" --image "$POOL_IMAGE" \
     --archive "$POOL_ARCHIVE" --archive-sha256 "$POOL_ARCHIVE_SHA" --apply
   sudo scripts/banneret/pool/host-setup --size "$POOL_SIZE" --image "$POOL_IMAGE" --check
   ```

3. Use the boot mount entry in the [Pool host guide](../../../docs/banneret/pool-host.md#join-a-linux-pool-host) when the machine will reboot into service. Check the live backing file and that XFS reports project accounting and enforcement enabled.

   ```sh
   findmnt -M /srv/banneret-homes -o SOURCE,FSTYPE,OPTIONS
   sudo xfs_quota -x -c state /srv/banneret-homes
   ```

4. Set `runner.images` to the approved digest and repository mapping. Point `runner.throwaway.image_store` at the printed `/srv/banneret-data/pool-fixture-images/<manifest-sha256>` directory. This is the read-only additional image store. Select `fuse-overlayfs` for the shared image consumer so it can honor the fixture's original modes and ownership. Keep each throwaway account's writable graph and run roots separate. For a personal host, load and verify the same pinned fixture image in the owner's own rootless store before booking. The setup command does not populate login accounts' private stores.
5. Run the following checks under each relevant fixture login. For a throwaway, use its allocated user manager and the runner's graph root, run root and additional image store. Verify the digest resolves without a pull and that Podman can find its named `runsc` runtime.

   ```sh
   podman info --format '{{.Host.Security.Rootless}} {{.Host.CgroupVersion}} {{.Host.CgroupControllers}} {{.Store.GraphRoot}}'
   podman --runtime=runsc info --format '{{.Host.OCIRuntime.Path}}'
   podman image inspect --format '{{.Digest}}' "$POOL_IMAGE"
   ```

## Confirm limits with the booking account

- [ ] Give the fixture owner a private Podman graph root under the account home and non-overlapping subordinate UID and GID ranges. Rootless `--userns=auto` needs a free range. Keep throwaway UID and sub-ID allocations reserved to Pool and validate at least three successful allocations for the test below.
- [ ] Verify delegated `cpu`, `memory` and `pids` controllers in the login's systemd user manager. The host can have cgroup v2 while the login lacks delegation. Check `systemctl show user@UID.service -p Delegate -p ControlGroup` and the controller list from `podman info`. On a running throwaway, check the per-user slice's `CPUQuotaPerSecUSec`, `MemoryMax` and `TasksMax`. [Podman runtime flags](https://docs.podman.io/en/stable/markdown/podman-run.1.html)
- [ ] Confirm the writable-layer cap on the selected rootless storage driver. The XFS mount's project accounting, the account home's project hard limit and Podman's per-container `--storage-opt size=…` are separate checks. Rootless overlay and fuse-overlayfs support varies by kernel and Podman build. On a disposable image and account, confirm a sandbox starts with the published disk limit and a bounded write just above that limit fails. Check the account's XFS project hard limit separately. An unsupported or unmeasurable limit blocks validating that host. [Podman storage configuration](https://github.com/containers/storage/blob/main/storage.conf)
- [ ] The personal runner uses `--userns=auto` and requests `:idmap` for sign-in binds. Podman documents `:idmap` as rootful-only. A stock rootless host can test credential-free bookings. It cannot certify personal sign-in mounts. Keep `runner.sign_ins` empty for the credential-free fixture and retain the runner's failure when an idmapped bind is unavailable. [Podman volume options](https://docs.podman.io/en/stable/markdown/podman-run.1.html#volume-v-source-volume-host-dir-container-dir-options)

## Run the attended integration test

**Personal acceptance criteria 2 and 8 need real host.** Run this after the setup check passes, with a Hub, relay and runner that include the [personal host runner](https://github.com/CoreosG/banneret-hub/pull/477), [personal host registration](https://github.com/CoreosG/banneret-hub/pull/481) and [outside booking runner](https://github.com/CoreosG/banneret-hub/pull/478). The test observes the live host and the booking owner supplies the terminal relay receipt. CI skips this test. In the examples, `POOL_FIXTURE_RELAY` is the fixture origin without a trailing slash.

1. Create a fixture company, a confirmed fixture person and a fresh Hub profile. Use a fixture relay reachable from the containers, with HTTPS and a trusted certificate. A relay listening on host loopback is reachable from a container only when the test network routes it there. If a personal host's fixture relay is on a private range, use `runner.network_allow` to allow that fixture relay's address explicitly. Use an empty sign-in map throughout.
2. Enable `pool.personal` on the fixture relay. As the confirmed person, register the Linux machine using the personal-host registration on the originating fixture Hub. Run the personal agent as that Linux owner with its private host file. Request a booking using `banneret_sandbox_request` on the originating Hub, then pair and enrol the sandbox as the same fixture person using the [sandbox runner pairing steps](../../../docs/banneret/pool-host.md#sandbox-runner). Confirm that the running receipt names the enrolled sandbox machine. Give startup time for enrolment within the offered limit.
3. Run the personal test as the fixture Linux owner while each booking is live. Use three fresh bookings and distinct cases. Configure generous idle and time limits for `cancel`. For `time`, use a run limit longer than setup and enrolment but shorter than idle. For `idle`, leave the booking unused and set the idle limit shorter than the run limit. Start the observer before triggering each case. `--timeout` overrides the per-transition wait in seconds.

   ```sh
   scripts/banneret/pool/host-integration --run --origin "$POOL_FIXTURE_RELAY" \
     --case cancel --booking "$CANCEL_BOOKING"
   scripts/banneret/pool/host-integration --run --origin "$POOL_FIXTURE_RELAY" \
     --case time --booking "$TIME_BOOKING" --timeout 900
   scripts/banneret/pool/host-integration --run --origin "$POOL_FIXTURE_RELAY" \
     --case idle --booking "$IDLE_BOOKING" --timeout 900
   ```

   The test checks the registered personal host, the actual rootless Podman store under the fixture owner's home, and the container running under gVisor. It waits for the host to release the booking, then checks the terminal receipt and confirms Podman has removed both the labeled container and the exact container ID. At the prompt use `banneret_sandbox_status` from the originating Hub. Paste only the `id`, `state` and `reason` fields as one line of JSON.

4. On the shared fixture host, enable outside control and no-seat bookings in both the relay and `runner`. Provide two free slots, a dedicated throwaway UID and sub-ID range, a per-size task limit and the fixture image-store path from setup. Use long limits during the manual steps. Request and enrol two outside bookings with no seat or `runner.accounts` mapping. The accounts use `nologin`. To pair from the fixture administrator shell, select the `login` and `uid` for the pending fixture booking from the private `bookings.json` file. Set `POOL_FIXTURE_STORE` to the setup output. Use the same command prefix for `podman port` and `podman exec CONTAINER banneret pair` as in the pairing guide.

   ```sh
   sudo systemd-run --user --machine "$login@.host" --quiet --pipe --wait --collect -- \
     /usr/bin/podman --root "/srv/banneret-homes/$login/containers" \
     --runroot "/run/user/$uid/containers" --storage-opt "overlay.additionalimagestore=$POOL_FIXTURE_STORE" \
     ps --filter "label=banneret.sandbox=$FIRST_BOOKING"
   ```

   Run the observer as fixture administrator, then cancel each booking when prompted. After they end, request and enrol a third booking to check that the allocations were retired.

   ```sh
   sudo scripts/banneret/pool/host-integration --run --origin "$POOL_FIXTURE_RELAY" \
     --case throwaway --booking "$FIRST_BOOKING" --booking "$SECOND_BOOKING" --timeout 900
   ```

   Check the same relay receipt at each prompt. The observer checks rootless isolation between accounts and verifies that the homes, mounts, processes, groups, user runtime directories, subordinate ID assignments and owned files are removed. It checks that a later booking gets a fresh UID and sub-ID range. The runner retains its original UID reservation ledger.

5. If a check fails, keep the fixture's booking ID and returned state for diagnosis. Cancel outstanding fixture bookings through the originating Hub and use the Pool kit's documented cleanup flow for any quarantined slot.
