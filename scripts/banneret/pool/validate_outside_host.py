#!/usr/bin/python3
"""Opt-in real account and rootless gVisor test on a disposable pool host."""
import argparse
import fcntl
import json
import os
import subprocess
import sys
import time
from pathlib import Path

sys.dont_write_bytecode = True

from prepare_outside_host import DATA, STORE, check, fixture_reference, quota_size, root_directory, trusted_text

STATE = Path(DATA) / "outside-fixture-state"


def run_fixture(args, throwaway, podman):
    STATE.mkdir(mode=0o700, exist_ok=True)
    root_directory(STATE)
    with (STATE / "fixture.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        manifest = STATE / f"uid-{args.uid}.json"

        def clean(job):
            if job["account_phase"] == "ready":
                throwaway.start_manager(job)
                podman.clean(job)
            job["account_phase"] = "removing"
            throwaway.durable_save(manifest, job)
            throwaway.remove(job)
            manifest.unlink()

        if args.cleanup:
            job = json.loads(trusted_text(manifest))
            if job["uid"] != args.uid or job["image"] != args.fixture_image:
                raise ValueError("The fixture manifest names a different UID or image")
            clean(job)
            print("Fixture cleanup verified.")
            return

        if manifest.exists() or manifest.is_symlink():
            raise ValueError("A fixture manifest already exists for that UID. Use --cleanup first.")
        problems = check(args.fixture_image, args.quota_size)
        if problems:
            raise ValueError("\n".join(problems))
        reserved = throwaway.reserve(
            STATE,
            {"throwaway": {"uids": [args.uid, args.uid], "subids": args.subids,
                           "tasks": {"fixture": 128},
                           "image_store": str(STORE)}},
            "fixture",
            [],
        )
        if reserved is None:
            raise ValueError("Choose a fresh test UID and a dedicated range with free subordinate IDs.")
        job = dict(
            id=f"outside-fixture-{args.uid}", name=f"banneret-tmp-478-{args.uid}",
            login=reserved["name"], uid=args.uid, throwaway=reserved["throwaway"],
            control="outside", image=args.fixture_image,
            limits={"cpu": 1, "memory": "512m", "disk": "2G"},
            account_phase="reserved",
        )
        throwaway.durable_save(manifest, job)
        try:
            throwaway.provision(job)
            job["account_phase"] = "ready"
            job["host_until"] = int(time.time()) + 90
            throwaway.durable_save(manifest, job)
            if podman.command(job, "info", "--format", "{{.Host.Security.Rootless}}") != "true":
                raise RuntimeError("The booking account is not using rootless Podman")
            podman.start(job)
            throwaway.durable_save(manifest, job)
            podman.verify(job)
            cid = job["container_id"]
            rows = json.loads(podman.command(job, "container", "inspect", cid))
            if Path(rows[0].get("OCIRuntime", "")).name != "runsc":
                raise RuntimeError("The outside container is not using runsc")
            env = (rows[0].get("Config") or {}).get("Env", [])
            proxy_keys = {"http_proxy", "https_proxy", "ftp_proxy", "all_proxy", "no_proxy"}
            if any(row.partition("=")[0].lower() in proxy_keys for row in env):
                raise RuntimeError("The outside container has a proxy environment variable")
            port = podman.command(job, "port", cid, "3793/tcp")
            host, separator, number = port.partition(":")
            if host != "127.0.0.1" or not separator or not number.isdigit() or not 1 <= int(number) <= 65535:
                raise RuntimeError("The outside container is not published on an ephemeral loopback port")
        finally:
            clean(job)
        print("Verified rootless runsc, outside container configuration, and account cleanup.")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true", help="Run the real fixture on this disposable host")
    parser.add_argument("--cleanup", action="store_true", help="Retry cleanup for the saved fixture UID")
    parser.add_argument("--uid", type=int)
    parser.add_argument("--subids", nargs=2, type=int, metavar=("FIRST", "LAST"),
                        help="Dedicated subordinate UID and GID range, inclusive")
    parser.add_argument("--fixture-image", type=fixture_reference)
    parser.add_argument("--quota-size", default="8G", type=quota_size)
    args = parser.parse_args(argv)
    if not args.apply:
        print("Dry run. With --apply, provision one throwaway account, start an outside sandbox, and verify cleanup.")
        return 0
    if args.uid is None or not 60000 <= args.uid < 100000 or args.fixture_image is None:
        parser.error("--apply requires a fresh --uid in 60000–99999 and --fixture-image")
    if not args.cleanup and (
        args.subids is None or not 100000 <= args.subids[0] <= args.subids[1] < 2**31
        or args.subids[1] - args.subids[0] + 1 < 65536
    ):
        parser.error("--apply requires --subids FIRST LAST with at least 65536 dedicated IDs")
    if os.geteuid() != 0:
        raise PermissionError("Run from a root terminal on the fixture host")
    root_directory(Path(DATA))
    if Path("/etc/banneret-pool.json").exists() or Path("/var/lib/banneret-pool").exists():
        raise ValueError("Use a disposable host with no pool enrolment or runner state.")
    if subprocess.run(["systemctl", "is-active", "--quiet", "banneret-pool.service"],
                      check=False, timeout=10).returncode == 0:
        raise ValueError("Use a disposable host with the pool agent stopped.")
    try:
        import throwaway
        from sandbox import Podman
    except ModuleNotFoundError as error:
        if error.name != "throwaway":
            raise
        raise ValueError("Use a checkout containing the outside-control runner from PR #478.") from error

    class FixturePodman(Podman):
        def command(self, job, *args):
            if args[0] == "create":
                args = (args[0], "--label", "org.testcontainers=true",
                        "--label", "banneret.owner=pool-fixture", *args[1:])
            return super().command(job, *args)

    run_fixture(args, throwaway, FixturePodman())
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, RuntimeError, ValueError, subprocess.SubprocessError) as error:
        sys.exit(str(error))
