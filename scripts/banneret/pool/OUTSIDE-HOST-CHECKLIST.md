# Outside sandbox host checklist

Use a disposable Debian or Ubuntu pool host with systemd. The real validation creates a
throwaway OS user and runs a container. Keep the fixture host separate from any enrolled
pool host, live relay, service state or provider credentials. Use the runner source from
PR #478 for validation. A checkout without that runner can still do host setup.

- [ ] Mount a dedicated ext4 fixture disk at `/srv/banneret-data`. Leave
  `/srv/banneret-homes` absent or empty. The setup reuses the pool's loop-backed XFS
  filesystem helper with project quotas. Confirm the fixture disk can hold the requested
  quota image and the fixture image layers.
- [ ] Have the host administrator configure the approved signed sources for Debian
  packages and the [gVisor runsc package](https://gvisor.dev/docs/user_guide/install/).
  The setup installs missing packages through those sources, registers runsc in
  Podman's config, and prepares a dedicated root-controlled overlay image store. Check
  that AppArmor or the host's equivalent permits the installed rootless runtime to map
  UIDs and GIDs. Keep host security policy in force.
- [ ] Choose a public test registry image with Banneret Hub and Node. Use the digest of
  the platform's image manifest. Build the fixture without relay config, provider
  sign-ins, proxy settings or other credentials. Use an unused UID in the dedicated
  60000–99999 fixture range. Reserve a dedicated range with at least 65536 free
  subordinate IDs for both UIDs and GIDs. Use a range that overlaps neither local
  accounts nor allocations in `/etc/subuid` and `/etc/subgid`.
- [ ] From a root terminal on the fixture host, open the repository and set the fixture
  reference below. Use the same image and size throughout.

  ```sh
  fixture='registry.example.test/test/hub@sha256:REPLACE_WITH_IMAGE_MANIFEST_DIGEST'
  python3 -B scripts/banneret/pool/prepare_outside_host.py --fixture-image "$fixture" --quota-size 8G
  python3 -B scripts/banneret/pool/prepare_outside_host.py --apply --fixture-image "$fixture" --quota-size 8G
  python3 -B scripts/banneret/pool/prepare_outside_host.py --check --fixture-image "$fixture" --quota-size 8G
  ```

  The first command prints a plan. The last reads package, runtime, mount and fixture
  store state. It exits 0 when those checks pass. Only `--apply` installs packages, mounts
  filesystems or pulls the pinned image. Rerunning it with the same inputs can reuse a
  previous setup. The mount must be available again after a reboot.

- [ ] After seeding, disconnect the fixture host from networks that can reach a live
  relay. From the same root terminal and checkout, run the real validation.

  ```sh
  python3 -B scripts/banneret/pool/validate_outside_host.py --apply --fixture-image "$fixture" --quota-size 8G --uid 65001 --subids 2000000 2065535
  ```

  Replace the example UID and subordinate range with the IDs reserved for the fixture. The test uses the real outside
  provisioner, that account's systemd manager, rootless Podman and runsc. It checks the
  container has no sign-in mounts or proxy variables, has an ephemeral loopback port,
  then verifies account cleanup. No relay client is used. CI can leave the script
  uninvoked. Without `--apply`, it prints the plan and exits.

- [ ] On success, the command prints that container and account cleanup were verified.
  The fixture UID and subordinate ID reservation remain on disk to prevent reuse. If interrupted or
  cleanup fails, keep the fixture manifest and retry using the same UID and image.

  ```sh
  python3 -B scripts/banneret/pool/validate_outside_host.py --apply --cleanup --fixture-image "$fixture" --quota-size 8G --uid 65001
  ```

  Resolve any cleanup error on the disposable host before treating the run as passed.
