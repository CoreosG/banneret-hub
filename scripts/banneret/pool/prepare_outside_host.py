#!/usr/bin/python3
"""Prepare a dedicated Linux host for an outside sandbox integration run."""
import argparse
import fcntl
import json
import os
import re
import shutil
import stat
import subprocess
import sys
import tempfile
from pathlib import Path

sys.dont_write_bytecode = True

from provision import DATA, HOMES, IMAGE, filesystem, mounted

PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin"
PODMAN = "/usr/bin/podman"
DROP_IN = Path("/etc/containers/containers.conf.d/61-banneret-pool-runsc.conf")
STORE = Path(DATA) / "outside-fixture-images"
SEED = STORE / "banneret-fixture.json"
PACKAGES = (
    "podman", "conmon", "runsc", "uidmap", "slirp4netns",
    "fuse-overlayfs", "xfsprogs", "acl", "python3-cryptography",
)
FIXTURE = re.compile(r"[a-z0-9][a-z0-9.:-]*/[a-z0-9][a-z0-9._/-]*@sha256:[0-9a-f]{64}")


def fixture_reference(value):
    registry = value.split("/", 1)[0]
    if not FIXTURE.fullmatch(value) or not (
        registry == "localhost" or "." in registry or ":" in registry
    ):
        raise argparse.ArgumentTypeError("Use a fully qualified fixture image pinned by SHA-256 digest")
    return value


def quota_size(value):
    if not re.fullmatch(r"[1-9][0-9]{0,5}G", value):
        raise argparse.ArgumentTypeError("Enter a positive size in GiB, for example 8G")
    return value


def command(*args, optional=False, env=None, timeout=30):
    result = subprocess.run(
        args, check=False, text=True, stdout=subprocess.PIPE, timeout=timeout,
        env={"PATH": PATH, "LC_ALL": "C"} if env is None else env,
    )
    if result.returncode and not (optional and result.returncode in (1, 2)):
        raise RuntimeError(f"{args[0]} failed ({result.returncode})")
    return result.stdout.strip()


def root_directory(path):
    for entry in (path, *path.parents):
        info = entry.lstat()
        if info.st_uid != 0 or info.st_mode & 0o022 or not stat.S_ISDIR(info.st_mode):
            raise ValueError(f"{entry} must be a root-controlled directory")


def trusted_text(path):
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o022:
        raise ValueError(f"{path} must be a root-controlled regular file")
    return path.read_text()


def replace_text(path, value):
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as fresh:
        temporary = Path(fresh.name)
        try:
            fresh.write(value)
            fresh.flush()
            os.fchmod(fresh.fileno(), 0o644)
            os.fsync(fresh.fileno())
            os.replace(temporary, path)
        finally:
            temporary.unlink(missing_ok=True)


def runtime_config():
    runsc = shutil.which("runsc", path=PATH)
    if runsc is None:
        raise ValueError("Install runsc from an approved signed gVisor package source")
    return f"[engine.runtimes]\nrunsc = [{json.dumps(runsc)}]\n"


def packages_missing(call):
    missing = []
    for package in PACKAGES:
        status = call("dpkg-query", "-W", "-f=${db:Status-Status}", package, optional=True)
        if status != "installed":
            missing.append(package)
    return missing


def check(fixture, size, call=command):
    problems = []
    if not Path("/sys/fs/cgroup/cgroup.controllers").is_file():
        problems.append("The host must boot with cgroup v2")
    try:
        if call("systemctl", "is-active", "systemd-logind.service") != "active":
            problems.append("systemd-logind is not active")
    except (OSError, RuntimeError) as error:
        problems.append(f"Could not verify the systemd user-manager prerequisite: {error}")
    missing = packages_missing(call)
    if missing:
        problems.append("Missing packages: " + ", ".join(missing))
    try:
        if not Path(PODMAN).is_file() or not os.access(PODMAN, os.X_OK):
            problems.append(f"Missing executable: {PODMAN}")
        if trusted_text(DROP_IN) != runtime_config():
            problems.append(f"Runtime registration differs at {DROP_IN}")
    except (OSError, ValueError) as error:
        problems.append(f"Runtime registration unavailable: {error}")
    try:
        root_directory(Path(DATA))
        root_directory(Path(HOMES))
        if not mounted(call, Path(IMAGE), Path(HOMES)):
            problems.append(f"No XFS project-quota mount at {HOMES}")
        elif Path(IMAGE).stat().st_size != int(size[:-1]) * 1024**3:
            problems.append(f"The quota image does not have the requested size {size}")
    except (RuntimeError, ValueError, OSError) as error:
        problems.append(f"Quota mount unavailable: {error}")
    try:
        root_directory(STORE)
        if json.loads(trusted_text(SEED)) != {"image": fixture, "seeded": True}:
            problems.append(f"Fixture image has not been seeded at {STORE}")
        trusted_text(STORE / "overlay-images" / "images.json")
    except (OSError, ValueError) as error:
        problems.append(f"Fixture image store unavailable: {error}")
    return problems


def seed_store(fixture, call):
    if not STORE.exists():
        STORE.mkdir(mode=0o755)
    root_directory(STORE)
    if SEED.exists() or SEED.is_symlink():
        previous = json.loads(trusted_text(SEED))
        if previous.get("image") != fixture:
            raise ValueError("The fixture image store already names another digest")
    else:
        if any(STORE.iterdir()):
            raise ValueError("Refusing to use a populated image store without a fixture record")
        replace_text(SEED, json.dumps({"image": fixture, "seeded": False}) + "\n")

    with tempfile.TemporaryDirectory(prefix="outside-seed-", dir=DATA) as temporary:
        env = {
            "PATH": PATH,
            "LC_ALL": "C",
            "HOME": temporary,
            "XDG_RUNTIME_DIR": temporary,
        }
        podman = (PODMAN, "--storage-driver", "overlay", "--root", str(STORE),
                  "--runroot", temporary + "/run")
        call(*podman, "pull", "--policy=missing", "--tls-verify=true", fixture,
             env=env, timeout=600)
        digests = json.loads(call(*podman, "image", "inspect", "--format", "{{json .RepoDigests}}",
                                  fixture, env=env))
        if fixture not in digests:
            raise ValueError("The seeded image does not have the requested repository digest")
    replace_text(SEED, json.dumps({"image": fixture, "seeded": True}) + "\n")


def apply(fixture, size, call=command):
    if os.geteuid() != 0:
        raise PermissionError("Apply from a root terminal on the fixture host")
    root_directory(Path(DATA))
    if call("findmnt", "-rn", "-M", DATA, "-o", "FSTYPE") != "ext4":
        raise ValueError(f"Mount the fixture ext4 data disk at {DATA} first")
    with (Path(DATA) / ".outside-setup.lock").open("a") as setup_lock:
        fcntl.flock(setup_lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        missing = packages_missing(call)
        if missing:
            call("apt-get", "update", timeout=300)
            call("apt-get", "install", "--yes", "--no-install-recommends", *missing, timeout=600)
        config = runtime_config()
        DROP_IN.parent.mkdir(parents=True, exist_ok=True)
        root_directory(DROP_IN.parent)
        if DROP_IN.exists() or DROP_IN.is_symlink():
            if trusted_text(DROP_IN) != config:
                raise ValueError(f"Refusing to replace existing runtime registration {DROP_IN}")
        else:
            replace_text(DROP_IN, config)
        filesystem(Path("/"), size, call)
        seed_store(fixture, call)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--check", action="store_true", help="Read readiness without changing the host")
    modes.add_argument("--apply", action="store_true", help="Prepare the fixture host")
    parser.add_argument("--fixture-image", required=True, type=fixture_reference)
    parser.add_argument("--quota-size", default="8G", type=quota_size)
    args = parser.parse_args(argv)
    if not (args.check or args.apply):
        print(f"Dry run. Install missing approved packages ({', '.join(PACKAGES)}).")
        print(f"Register runsc at {DROP_IN}. Mount {IMAGE} ({args.quota_size}) at {HOMES} with project quotas.")
        print(f"Seed {args.fixture_image} into {STORE}. Use --check to read host readiness.")
        return 0
    if args.apply:
        apply(args.fixture_image, args.quota_size)
    problems = check(args.fixture_image, args.quota_size)
    if problems:
        print("\n".join(problems), file=sys.stderr)
        return 1
    print("Outside sandbox fixture prerequisites are in place.")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, RuntimeError, ValueError, subprocess.SubprocessError) as error:
        sys.exit(str(error))
