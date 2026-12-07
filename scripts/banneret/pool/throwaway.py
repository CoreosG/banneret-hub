"""Allocate and remove one private rootless account for an outside booking."""
import grp
import json
import os
import pwd
import shutil
import stat
import subprocess
from pathlib import Path

from provision import HOMES, IMAGE, mounted
from relay import save

NOLOGIN = "/usr/sbin/nologin"
SUBID_FILES = (Path("/etc/subuid"), Path("/etc/subgid"))
SUBID_COUNT = 65536


def command(*args, optional=False, timeout=30):
    result = subprocess.run(args, text=True, capture_output=True, timeout=timeout)
    if result.returncode and not (optional and result.returncode in (1, 2)):
        raise RuntimeError(f"{args[0]} failed ({result.returncode})")
    return result.stdout.strip()


def lookup(get, identity):
    try:
        return get(identity)
    except KeyError:
        return None


def settings(runner, size):
    config = runner.get("throwaway", {})
    bounds = config.get("uids")
    subids = config.get("subids")
    tasks = config.get("tasks", {}).get(size)
    image_store = config.get("image_store")
    if bounds is None or subids is None or tasks is None or image_store is None:
        return None
    if (not isinstance(bounds, list) or len(bounds) != 2 or any(type(uid) is not int for uid in bounds)
            or not 60000 <= bounds[0] <= bounds[1] < 100000):
        raise ValueError("runner.throwaway.uids must be a dedicated range from 60000 through 99999")
    if (not isinstance(subids, list) or len(subids) != 2 or any(type(i) is not int for i in subids)
            or not 100000 <= subids[0] <= subids[1] < 2**31
            or subids[1] - subids[0] + 1 < SUBID_COUNT):
        raise ValueError("runner.throwaway.subids must give a dedicated range of at least 65536 IDs")
    if type(tasks) is not int or tasks <= 0:
        raise ValueError("runner.throwaway.tasks must set a positive per-size task ceiling")
    if not isinstance(image_store, str) or "," in image_store or not Path(image_store).is_absolute():
        raise ValueError("runner.throwaway.image_store must be an absolute path")
    return bounds, subids, tasks, image_store


def reserve(directory, runner, size, seats):
    config = settings(runner, size)
    if config is None:
        return None
    (first, last), (sub_first, sub_last), tasks, image_store = config
    ledger = directory / "throwaway-uids.json"
    records = json.loads(ledger.read_text()) if ledger.exists() else []
    reserved = {row["uid"] for row in records} | {seat["uid"] for seat in seats}
    blocked = [(row["subid"], row["subid"] + SUBID_COUNT) for row in records]
    blocked.extend((start, end) for path in SUBID_FILES for _, start, end in subid_rows(path))
    blocked.extend((entry.pw_uid, entry.pw_uid + 1) for entry in pwd.getpwall())
    blocked.extend((entry.gr_gid, entry.gr_gid + 1) for entry in grp.getgrall())
    subid = sub_first
    for start, end in sorted(blocked):
        if subid + SUBID_COUNT <= start:
            break
        if start < subid + SUBID_COUNT and subid < end:
            subid = end
    if subid + SUBID_COUNT - 1 > sub_last:
        return None
    for uid in range(first, last + 1):
        login = f"br-sbx-{uid}"
        if (uid in reserved or lookup(pwd.getpwuid, uid) or lookup(pwd.getpwnam, login)
                or lookup(grp.getgrgid, uid) or lookup(grp.getgrnam, login) or
                os.path.lexists(Path(HOMES) / login)):
            continue
        durable_save(ledger, [*records, {"uid": uid, "subid": subid}])
        return dict(name=login, uid=uid, throwaway={"image_store": image_store, "tasks": tasks,
                                                 "subid": subid})
    return None


def durable_save(path, value):
    save(path, value)
    fd = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def exact_account(job, home):
    login, uid = job["login"], job["uid"]
    if login != f"br-sbx-{uid}" or not 60000 <= uid < 100000:
        raise RuntimeError("Invalid throwaway account identity")
    account = lookup(pwd.getpwnam, login)
    if account is None:
        if lookup(pwd.getpwuid, uid):
            raise RuntimeError("Throwaway sandbox UID was reassigned")
    elif (account.pw_uid, account.pw_gid, account.pw_dir, account.pw_shell) != (uid, uid, str(home), NOLOGIN):
        raise RuntimeError("Throwaway sandbox account changed")
    return account


def subid_rows(path):
    rows = (line.split(":") for line in path.read_text().splitlines() if line)
    return [(name, int(start), int(start) + int(count)) for name, start, count in rows]


def subordinate_ids(job, *, present):
    login, uid = job["login"], job["uid"]
    start = job["throwaway"]["subid"]
    end = start + SUBID_COUNT
    for path, option in zip(SUBID_FILES, ("--add-subuids", "--add-subgids"), strict=True):
        ranges = subid_rows(path)
        owners = (login, str(uid))
        owned = [(low, high) for name, low, high in ranges if name in owners]
        if not present:
            if owned:
                raise RuntimeError("Throwaway subordinate IDs remain")
            continue
        if any(start < high and low < end for name, low, high in ranges if name not in owners):
            raise RuntimeError("Throwaway sandbox subordinate IDs overlap another account")
        if not owned:
            command("usermod", option, f"{start}-{end - 1}", login)
            owned = [(low, high) for name, low, high in subid_rows(path) if name in owners]
        if owned != [(start, end)]:
            raise RuntimeError("Throwaway account subordinate IDs changed")


def verify_image_store(path):
    if path == Path("/") or path.resolve(strict=True) != path:
        raise RuntimeError("Throwaway sandbox image store must be a real directory")
    for entry in (path, *path.parents):
        info = entry.stat()
        if info.st_uid != 0 or info.st_mode & 0o022 or not stat.S_ISDIR(info.st_mode):
            raise RuntimeError("Throwaway sandbox image store must be controlled by root")


def home_and_slice(job):
    uid, login = job["uid"], job["login"]
    home = Path(HOMES) / login
    drop = Path(f"/etc/systemd/system/user-{uid}.slice.d/61-banneret-sandbox.conf")
    account = exact_account(job, home)
    if home.parent.stat().st_uid != 0 or home.parent.stat().st_mode & 0o022:
        raise RuntimeError("Throwaway sandbox homes must be controlled by root")
    if not mounted(command, Path(IMAGE), home.parent) or home.parent.is_symlink():
        raise RuntimeError("Throwaway sandbox quota filesystem is unavailable")
    if home.is_symlink() or drop.parent.is_symlink() or drop.is_symlink():
        raise RuntimeError("Throwaway sandbox paths changed")
    return home, drop, account


def provision(job):
    home, drop, account = home_and_slice(job)
    uid, login = job["uid"], job["login"]
    size = job["limits"]
    image_store = Path(job["throwaway"]["image_store"])
    verify_image_store(image_store)
    if account is None:
        command("useradd", "-M", "-U", "-K", "SUB_UID_COUNT=0", "-K", "SUB_GID_COUNT=0",
                "-u", str(uid), "-d", str(home), "-s", NOLOGIN, "-p", "!", login)
    exact_account(job, home)
    subordinate_ids(job, present=True)
    home.mkdir(mode=0o700, exist_ok=True)
    info = home.stat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid not in (0, uid) or info.st_mode & 0o077:
        raise RuntimeError("Throwaway sandbox home changed")
    command("xfs_quota", "-x", "-c", f"project -s -p {home} {uid}", HOMES)
    command("xfs_quota", "-x", "-c", f"limit -p bhard={size['disk']} {uid}", HOMES)
    drop.parent.mkdir(parents=True, exist_ok=True)
    drop.write_text(f"[Slice]\nCPUQuota={size['cpu'] * 100}%\nMemoryMax={size['memory']}\n"
                    f"TasksMax={job['throwaway']['tasks']}\n")
    os.chown(home, uid, uid)
    command("systemctl", "daemon-reload")
    start_manager(job)


def start_manager(job):
    if exact_account(job, Path(HOMES) / job["login"]) is None:
        raise RuntimeError("Throwaway sandbox account is missing")
    command("systemctl", "start", f"user@{job['uid']}.service")


def podman_environment(job):
    if "throwaway" not in job:
        return []
    home = Path(HOMES) / job["login"]
    image_store = Path(job["throwaway"]["image_store"])
    verify_image_store(image_store)
    # The writable graph and run roots are private even when the image layers are shared.
    return ["--root", str(home / "containers"), "--runroot", f"/run/user/{job['uid']}/containers",
            "--storage-opt", f"overlay.additionalimagestore={image_store}"]


def verify_no_processes(uid, subid):
    rows = command("ps", "-eo", "uid=,euid=,suid=,fuid=,gid=,egid=,sgid=,fgid=").splitlines()
    if any(int(i) == uid or subid <= int(i) < subid + SUBID_COUNT for row in rows for i in row.split()):
        raise RuntimeError("Throwaway sandbox processes still exist")


def verify_no_files(uid, subid):
    ownership = ["(", "-uid", str(uid), "-o", "-gid", str(uid)]
    for kind in ("-uid", "-gid"):
        ownership.extend(["-o", "(", kind, f"+{subid - 1}", kind, f"-{subid + SUBID_COUNT}", ")"])
    ownership.extend([")", "-print", "-quit"])
    roots = (HOMES, "/tmp", "/var/tmp", "/dev/shm", f"/run/user/{uid}")
    for path in dict.fromkeys(Path(root).resolve() for root in roots):
        if path.exists() and command("find", str(path), "-xdev", *ownership, timeout=60):
            raise RuntimeError("Throwaway sandbox files still exist")


def mounts():
    mount_rows = json.loads(command("findmnt", "--json", "--list", "-o", "TARGET,FSTYPE"))["filesystems"]
    return [(Path(row["target"]), row["fstype"]) for row in mount_rows]


def remove(job):
    home, drop, account = home_and_slice(job)
    uid, login = job["uid"], job["login"]
    if account is not None:
        command("loginctl", "disable-linger", login)
    command("systemctl", "stop", f"user-{uid}.slice", f"user@{uid}.service", f"user-runtime-dir@{uid}.service")
    verify_no_processes(uid, job["throwaway"]["subid"])
    filesystems = mounts()
    if any(path == home or home in path.parents for path, _ in filesystems):
        raise RuntimeError("A mount still exists inside the throwaway sandbox home")
    if home.exists():
        command("xfs_quota", "-x", "-c", f"project -C -p {home} {uid}", HOMES)
        shutil.rmtree(home)
    command("xfs_quota", "-x", "-c", f"limit -p bhard=0 {uid}", HOMES)
    if account is not None:
        command("userdel", login)
    group = lookup(grp.getgrnam, login)
    if group is not None:
        if group.gr_gid != uid or group.gr_mem:
            raise RuntimeError("Throwaway sandbox group changed")
        command("groupdel", login)
    drop.unlink(missing_ok=True)
    if drop.parent.exists() and not any(drop.parent.iterdir()):
        drop.parent.rmdir()
    command("systemctl", "daemon-reload")
    subordinate_ids(job, present=False)
    if exact_account(job, home) is not None or home.exists() or drop.exists():
        raise RuntimeError("Throwaway sandbox account cleanup is incomplete")
    verify_no_processes(uid, job["throwaway"]["subid"])
    verify_no_files(uid, job["throwaway"]["subid"])
