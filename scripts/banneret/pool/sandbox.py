"""Durable host bookings. Container commands run through the member's user manager."""
import base64
import errno
import hashlib
import json
import os
import pwd
import re
import stat
from contextlib import ExitStack, nullcontext
import subprocess
import time
from datetime import datetime, timezone
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import quote

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from relay import allows_image, save
import sandbox_network
import throwaway
from outside_control import INSIDE, OUTSIDE, control_facts, offer_mode, runtime_arguments, verify_outside

SIGN_IN_ENV = {
    "claudeAgent": "CLAUDE_CONFIG_DIR",
    "codex": "CODEX_HOME",
    "cursor": "CURSOR_DATA_DIR",
}
# The file that signs each provider in. A personal host copies this file and nothing else, so a
# provider with no known file gets no sign-in there.
SIGN_IN_FILES = {
    "claudeAgent": ".credentials.json",
    "codex": "auth.json",
}
SIGN_IN_FILE_LIMIT = 1024 * 1024
SIGN_IN_ROOT = "/run/banneret-sign-ins"
HOST_MOUNTS = Path("/run/banneret-pool-mounts")
DIR_FLAGS = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
CONTAINER_ID = re.compile("[0-9a-f]{64}")


def timestamp(value):
    return datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp()


def seconds(value):
    if value is None or value == "none":
        return None
    match = re.fullmatch(r"([1-9][0-9]*)([smh])", value)
    if not match:
        raise ValueError("Invalid sandbox duration")
    return int(match[1]) * {"s": 1, "m": 60, "h": 3600}[match[2]]


def lower_limit(*limits):
    return min((limit for limit in limits if limit is not None), default=None)


def booking_account(job):
    try:
        account = pwd.getpwnam(job["login"])
    except KeyError as error:
        raise RuntimeError("Sandbox account missing") from error
    minimum_uid = 1 if job.get("personal") else 1000
    if account.pw_uid != job["uid"] or account.pw_uid < minimum_uid:
        raise RuntimeError("Sandbox account changed")
    return account


def sign_in_source(home, uid, relative, stack):
    home = Path(home)
    parts = relative.split("/")
    if not home.is_absolute() or home == Path("/") or any(part in ("", ".", "..") for part in parts):
        return None
    depth = len(home.parts) - 1
    try:
        with ExitStack() as opened:
            fd = os.open("/", DIR_FLAGS)
            opened.callback(os.close, fd)
            for index, part in enumerate((*home.parts[1:], *parts), start=1):
                if part in (".", ".."):
                    return None
                fd = os.open(part, DIR_FLAGS, dir_fd=fd)
                opened.callback(os.close, fd)
                if index >= depth and os.fstat(fd).st_uid != uid:
                    return None
            pinned = os.dup(fd)
            stack.callback(os.close, pinned)
            return pinned
    except (FileNotFoundError, NotADirectoryError, PermissionError):
        return None


def inode(info):
    return info.st_dev, info.st_ino


def mount_directory(job):
    if not re.fullmatch(r"[a-z0-9-]+", job["name"]):
        raise RuntimeError("Invalid sandbox mount directory")
    return HOST_MOUNTS / job["name"]


def pin_mount(fd, path):
    path.mkdir(mode=0o700)
    # The fd survives exec. The root-owned target remains stable across Podman's path resolution.
    subprocess.run(["/usr/bin/mount", "--no-canonicalize", "--bind", f"/proc/self/fd/{fd}", path],
                   pass_fds=(fd,), capture_output=True, timeout=15, check=True)
    if inode(path.stat()) != inode(os.fstat(fd)):
        raise RuntimeError("Sandbox sign-in mount changed")


def open_mount_directory(job):
    HOST_MOUNTS.mkdir(mode=0o711, exist_ok=True)
    info = HOST_MOUNTS.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o022:
        raise RuntimeError("Unsafe sandbox mount directory")
    HOST_MOUNTS.chmod(0o711)
    directory = mount_directory(job)
    directory.mkdir(mode=0o700)
    # Only the booking account can traverse this root-owned path.
    subprocess.run(["/usr/bin/setfacl", "-m", f"u:{job['uid']}:--x", directory],
                   capture_output=True, timeout=15, check=True)
    return directory


def personal_runtime_root(uid):
    runtime = Path("/run/user") / str(uid)
    info = runtime.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != uid or info.st_mode & 0o077:
        raise RuntimeError("Personal host needs an owner-only user runtime directory")
    return runtime / "banneret-pool-mounts"


def personal_sign_in_directory(job):
    """The owner-only tmpfs folder that holds one personal booking's sign-in copies."""
    if not re.fullmatch(r"banneret-[0-9a-f]{64}", job["name"]):
        raise RuntimeError("Invalid sandbox mount directory")
    return personal_runtime_root(job["uid"]) / job["name"]


def open_sign_in_copy_directory(job):
    directory = personal_sign_in_directory(job)
    root = directory.parent
    root.mkdir(mode=0o700, exist_ok=True)
    info = root.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != job["uid"] or info.st_mode & 0o077:
        raise RuntimeError("Unsafe personal sign-in directory")
    directory.mkdir(mode=0o700)
    return directory


def read_sign_in(folder, uid, name):
    try:
        fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=folder)
    except (FileNotFoundError, PermissionError):
        return None
    except OSError as error:
        if error.errno != errno.ELOOP:
            raise
        return None
    with ExitStack() as opened:
        opened.callback(os.close, fd)
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_uid != uid:
            return None
        with os.fdopen(fd, "rb", closefd=False) as file:
            data = file.read(SIGN_IN_FILE_LIMIT + 1)
    return data if len(data) <= SIGN_IN_FILE_LIMIT else None


def copy_sign_ins(home, uid, directory, sign_ins):
    """Personal hosts: rootless Podman cannot idmap the owner's folder, so the sandbox gets a copy.

    The sandbox runs under subordinate IDs, never the owner's, so it reads the copy through the
    "other" bits and owns nothing it could change. `directory` keeps everyone else on the host out.
    """
    identities, missing = {}, []
    with ExitStack() as opened:
        for provider, relative in sign_ins.items():
            name = SIGN_IN_FILES.get(provider)
            folder = None if name is None else sign_in_source(home, uid, relative, opened)
            data = None if folder is None else read_sign_in(folder, uid, name)
            if data is None:
                missing.append(provider)
                continue
            copy = directory / provider
            copy.mkdir(mode=0o700)
            with open(copy / name, "xb") as file:
                os.fchmod(file.fileno(), 0o444)
                file.write(data)
            copy.chmod(0o555)
            identities[provider] = (*inode(os.fstat(folder)), *inode(copy.lstat()))
    return identities, missing


def verify_sign_in_copy(home, uid, relative, copy, identity):
    with ExitStack() as opened:
        folder = sign_in_source(home, uid, relative, opened)
        if folder is None or (*inode(os.fstat(folder)), *inode(copy.lstat())) != tuple(identity):
            raise RuntimeError("Personal sandbox sign-in source changed")


def remove_sign_in_copies(directory):
    if not directory.exists():
        return
    for provider, name in SIGN_IN_FILES.items():
        copy = directory / provider
        if not copy.exists():
            continue
        copy.chmod(0o700)
        (copy / name).unlink(missing_ok=True)
        copy.rmdir()
    directory.rmdir()


def stage_sign_ins(home, uid, directory, sign_ins):
    identities, missing = {}, []
    with ExitStack() as pinned:
        for provider, relative in sign_ins.items():
            fd = sign_in_source(home, uid, relative, pinned)
            if fd is None:
                missing.append(provider)
                continue
            pin_mount(fd, directory / provider)
            identities[provider] = inode(os.fstat(fd))
    return identities, missing


def remove_mounts(directory):
    if not directory.exists():
        return
    for provider in SIGN_IN_ENV:
        source = directory / provider
        if not source.exists():
            continue
        mounted = subprocess.run(["/usr/bin/mountpoint", "-q", source],
                                 timeout=15, capture_output=True).returncode
        if mounted == 0:
            subprocess.run(["/usr/bin/umount", "--", source], timeout=15,
                           capture_output=True, check=True)
        elif mounted != 32:
            raise RuntimeError("Cannot verify sandbox sign-in cleanup")
        source.rmdir()
    directory.rmdir()


class Podman:
    def personal_environment(self, job):
        account = booking_account(job)
        if account.pw_uid != os.getuid() or os.getuid() != os.geteuid():
            raise RuntimeError("Personal sandboxes run as their host's owner")
        runtime = personal_runtime_root(account.pw_uid).parent
        env = {**os.environ, "HOME": account.pw_dir, "XDG_RUNTIME_DIR": str(runtime)}
        env.pop("CONTAINER_HOST", None)
        env.pop("CONTAINER_CONNECTION", None)
        return env

    def personal_command(self, job, *args):
        env = self.personal_environment(job)
        try:
            return subprocess.run(["/usr/bin/podman", *args], env=env, text=True,
                                  capture_output=True, timeout=45, check=True).stdout.strip()
        except subprocess.SubprocessError:
            raise RuntimeError("Personal sandbox runtime command failed") from None

    def mount_source(self, job, provider):
        if job.get("personal"):
            return personal_sign_in_directory(job) / provider
        return mount_directory(job) / provider

    def command(self, job, *args, input=None):
        if job.get("personal"):
            return self.personal_command(job, "unshare", "/usr/bin/podman", *args)
        booking_account(job)
        result = subprocess.run(["systemd-run", "--user", "--machine", job["login"] + "@.host",
                                 "--quiet", "--pipe", "--wait", "--collect", "--", "/usr/bin/podman",
                                 *throwaway.podman_environment(job), *args], text=True, capture_output=True,
                                timeout=45, check=True, **({"input": input} if input is not None else {}))
        return result.stdout.strip()

    def containers(self, job):
        rows = self.command(job, "ps", "-a", "--no-trunc", "--filter",
                            "label=banneret.booking=" + job["name"], "--format", "{{.ID}}")
        ids = rows.splitlines()
        if any(not CONTAINER_ID.fullmatch(cid) for cid in ids):
            raise RuntimeError("Cannot verify sandbox container IDs")
        return ids

    def verify(self, job, *, running=True):
        cid = job.get("container_id")
        if not cid or not CONTAINER_ID.fullmatch(cid) or self.containers(job) != [cid]:
            raise RuntimeError("Sandbox container identity changed")
        rows = json.loads(self.command(job, "container", "inspect", cid))
        if not isinstance(rows, list) or len(rows) != 1 or not isinstance(rows[0], dict):
            raise RuntimeError("Cannot verify sandbox container")
        info = rows[0]
        labels = (info.get("Config") or {}).get("Labels") or {}
        if (info.get("Id") != cid or info.get("Name") != job["name"]
                or info.get("ImageDigest") != job["image"].rsplit("@", 1)[-1]
                or labels.get("banneret.booking") != job["name"]
                or labels.get("banneret.sandbox") != job["id"]
                or (running and info.get("State", {}).get("Running") is not True)):
            raise RuntimeError("Sandbox container identity changed")
        if job.get("personal"):
            host = info.get("HostConfig") or {}
            attached = (info.get("NetworkSettings") or {}).get("Networks") or {}
            if host.get("UsernsMode") != "auto":
                raise RuntimeError("Personal sandbox user namespace changed")
            if host.get("NetworkMode") != job["name"] or (running and set(attached) != {job["name"]}):
                raise RuntimeError("Personal sandbox network changed")
            if running:
                self.verify_personal_network(job)
        verify_outside(job, info)
        expected = job.get("mount_inodes", {})
        configured = job.get("sign_ins", {})
        missing = job.get("missing_sign_ins", [])
        if set(expected) != set(configured).difference(missing) or not set(missing) <= set(configured):
            raise RuntimeError("Sandbox sign-in mounts were not recorded")
        mounts = info.get("Mounts") or []
        if not isinstance(mounts, list) or len(mounts) != len(expected) or not all(
                isinstance(mount, dict) for mount in mounts):
            raise RuntimeError("Sandbox sign-in mounts changed")
        by_destination = {mount.get("Destination"): mount for mount in mounts}
        personal = job.get("personal")
        for provider, identity in expected.items():
            source = self.mount_source(job, provider)
            target = f"{SIGN_IN_ROOT}/{provider}"
            mount = by_destination.get(target, {})
            if (mount.get("Source") != str(source) or mount.get("Type") != "bind"
                    or mount.get("RW") is not False
                    or (not personal and inode(source.stat()) != tuple(identity))):
                raise RuntimeError("Sandbox sign-in mount changed")
            if personal:
                account = booking_account(job)
                verify_sign_in_copy(account.pw_dir, account.pw_uid, configured[provider],
                                    source, identity)

    def start(self, job):
        try:
            if self.containers(job):
                # A crash before recording the new ID cannot authorize a recovered container.
                self.verify(job)
                return job.get("missing_sign_ins", [])
            return self.create(job)
        except (OSError, RuntimeError, subprocess.SubprocessError, ValueError):
            self.clean(job)
            raise

    def create(self, job):
        size = job["limits"]
        if job.get("personal"):
            account = booking_account(job)
            store = self.personal_command(job, "info", "--format", "json")
            info = json.loads(store)
            graph = Path(info["store"]["graphRoot"]).resolve(strict=True)
            home = Path(account.pw_dir).resolve(strict=True)
            if (info["host"]["security"]["rootless"] is not True
                    or not graph.is_relative_to(home) or graph == home):
                raise RuntimeError("Personal Podman store must be rootless and inside the owner's home")
        host_until = job.get("host_until")
        timeout = []
        if host_until is not None:
            remaining = int(host_until - time.time())
            if remaining <= 0:
                raise RuntimeError("Sandbox host deadline elapsed before startup")
            timeout = ["--timeout", str(remaining)]
        # Clear a bind left by a crash before Podman created the container.
        self.clean_mounts(job)
        mounts, missing, identities = [], [], {}
        if sign_ins := job.get("sign_ins"):
            account = booking_account(job)
            if job.get("personal"):
                identities, missing = copy_sign_ins(account.pw_dir, account.pw_uid,
                                                    open_sign_in_copy_directory(job), sign_ins)
            else:
                identities, missing = stage_sign_ins(account.pw_dir, account.pw_uid,
                                                     open_mount_directory(job), sign_ins)
            for provider in identities:
                source = self.mount_source(job, provider)
                target = f"{SIGN_IN_ROOT}/{provider}"
                mounts.extend(["--volume", f"{source}:{target}:ro,nosuid,nodev,noexec",
                               "-e", f"{SIGN_IN_ENV[provider]}={target}"])
        isolation, firewall = [], nullcontext(None)
        if job.get("personal"):
            bridge = sandbox_network.bridge_name(job["name"])
            self.clean_personal_network(job)
            self.command(job, "network", "create", "--ipv6", "--disable-dns",
                         "--label", "banneret.booking=" + job["name"],
                         "--opt", "com.docker.network.bridge.name=" + bridge, job["name"])
            job["denied_routes"] = sandbox_network.host_routes()
            firewall = sandbox_network.protected_network(
                self.personal_environment(job), bridge, job["denied_routes"], job["network_allow"])
            isolation = ["--userns=auto", "--network", job["name"], "--no-hosts",
                         "--dns", "1.1.1.1", "--dns", "9.9.9.9"]
        duty = ["-e", "BANNERET_PERSONA_DUTY_LOOP=1"] if job.get("duty_runs") else []
        with firewall as receipt:
            if receipt is not None:
                job["firewall"] = receipt
            cid = self.command(job, "create", *timeout, "--pull=never", "--name", job["name"],
                               "--runtime=runsc", "--image-volume=ignore", "--security-opt=no-new-privileges",
                               "--cap-drop=ALL", "--cpus", str(size["cpu"]), "--memory", size["memory"],
                               "--storage-opt", "size=" + size["disk"], "--label", "banneret.sandbox=" + job["id"],
                               "--label", "banneret.booking=" + job["name"], *isolation,
                               "-p", "127.0.0.1::3793", "-e", "BANNERET_HOME=/tmp/banneret",
                               "-e", "BANNERET_SANDBOX_IMAGE=" + job["image"], *duty,
                               *runtime_arguments(job), *mounts, "--entrypoint", "banneret", job["image"], "serve", "--host", "0.0.0.0", "--port", "3793")
            job.update(container_id=cid, mount_inodes=identities, missing_sign_ins=missing)
            self.verify(job, running=False)
            if host_until is not None and time.time() >= host_until:
                raise RuntimeError("Sandbox host deadline elapsed before startup")
            if receipt is not None:
                self.verify_personal_network(job)
            self.command(job, "start", cid)
            self.verify(job)
        return missing

    def verify_personal_network(self, job):
        if sandbox_network.host_routes() != job.get("denied_routes"):
            raise RuntimeError("Personal sandbox host routes changed")
        bridge = sandbox_network.bridge_name(job["name"])
        receipt = self.personal_command(job, *sandbox_network.netns_args("verify", bridge))
        if receipt != job.get("firewall"):
            raise RuntimeError("Personal sandbox firewall changed")

    def clean_personal_network(self, job):
        name = job["name"]
        args = ("network", "ls", "--filter", "label=banneret.booking=" + name, "--format", "{{.Name}}")
        names = self.command(job, *args).splitlines()
        if names and names != [name]:
            raise RuntimeError("Cannot verify personal sandbox network")
        if names:
            self.command(job, "network", "rm", name)
            if self.command(job, *args):
                raise RuntimeError("Personal sandbox network still present")
        if names or job.get("firewall"):
            self.personal_command(job, *sandbox_network.netns_args("clean", sandbox_network.bridge_name(name)))

    def machine(self, job):
        path = "/tmp/banneret/userdata/banneret/relays/" + hashlib.sha256(job["origin"].encode()).hexdigest()[:16] + ".json"
        script = "const fs=require('node:fs');if(fs.existsSync(process.argv[1]))process.stdout.write(fs.readFileSync(process.argv[1]))"
        data = json.loads(self.command(job, "exec", job["container_id"], "node", "-e", script, path) or "{}")
        if (data.get("state") == "configured" and data.get("relayOrigin") == job["origin"]
                and data.get("me", {}).get("id") == job["person"]):
            return data["machineId"]

    def probe_outside(self, job):
        self.verify(job)
        script = ("fetch('http://127.0.0.1:3793/.well-known/t3/environment',"
                  "{signal:AbortSignal.timeout(2500)}).then(response=>{if(!response.ok)process.exitCode=1})"
                  ".catch(()=>{process.exitCode=1})")
        self.command(job, "exec", job["container_id"], "node", "-e", script)
        if self.machine(job) != job["machine"]:
            raise RuntimeError("Outside sandbox machine changed")

    def outside_tool(self, job, operation):
        script = Path(__file__).with_name("outside_tool.mjs").read_text()
        result = json.loads(self.command(job, "exec", "-i", "--user", "65534:65534", job["container_id"], "node",
                                         "--input-type=module", "-e", script, input=operation))
        if not isinstance(result.get("ok"), bool) or not isinstance(result.get("output"), str):
            raise RuntimeError("Sandbox tool response is invalid")
        return result

    def has_work(self, job):
        sql = "SELECT EXISTS(SELECT 1 FROM projection_thread_sessions WHERE active_turn_id IS NOT NULL) AS busy"
        script = ("const db=new(require('node:sqlite').DatabaseSync)('/tmp/banneret/userdata/statev2.sqlite',{readOnly:true});"
                  "console.log(db.prepare(process.argv[1]).get().busy)")
        return self.command(job, "exec", job["container_id"], "node", "-e", script, sql) == "1"

    def clean(self, job):
        ids = self.containers(job)
        recorded = job.get("container_id")
        if recorded and CONTAINER_ID.fullmatch(recorded) and recorded not in ids:
            ids.append(recorded)
        if ids:
            self.command(job, "rm", "--force", "--volumes", "--ignore", *ids)
        if self.containers(job) or (recorded and self.container_exists(job, recorded)):
            raise RuntimeError("Container still present")
        self.clean_mounts(job)
        if job.get("personal"):
            self.clean_personal_network(job)

    def container_exists(self, job, cid):
        rows = self.command(job, "ps", "-a", "--no-trunc", "--filter",
                            "id=" + cid, "--format", "{{.ID}}")
        return cid in rows.splitlines()

    def clean_mounts(self, job):
        if job.get("personal"):
            if job.get("sign_ins"):
                remove_sign_in_copies(personal_sign_in_directory(job))
        else:
            remove_mounts(mount_directory(job))


class Bookings:
    def __init__(self, directory, config, runtime, report, boot, now=time.time, *, personal_owner=None, outside_activity=None):
        self.path = directory / "bookings.json"
        self.jobs = json.loads(self.path.read_text()) if self.path.exists() else {}
        self.config, self.runtime, self.report, self.boot, self.now = config, runtime, report, boot, now
        self.personal_owner = personal_owner
        # What the host holds of the company's signed machine policy; empty without one.
        self.machine_policy = {}
        self.network_allow = (
            sandbox_network.networks(config["runner"].get("network_allow", []))
            if personal_owner is not None else []
        )
        self.outside_activity = outside_activity
        self.sign_ins = (config.get("runner") or {}).get("sign_ins", {})
        control_facts(config.get("runner") or {})
        if not isinstance(self.sign_ins, dict) or any(
                provider not in SIGN_IN_ENV or not isinstance(path, str) or any(
                    part in (".", "..") or not re.fullmatch(r"[a-zA-Z0-9._-]+", part) for part in path.split("/")
                ) for provider, path in self.sign_ins.items()):
            raise ValueError("runner.sign_ins must map built-in providers to directories relative to the seat home")

        for key, job in list(self.jobs.items()):
            if (self.personal_owner is not None and job.get("name")
                    and job["phase"] != "quarantined"
                    and (job.get("personal") != self.config["limits"]["id"]
                         or job.get("person") != self.personal_owner)):
                job["phase"] = "stale"
                self.persist()
                self.cleanup_ending(key)
                continue
            if job["phase"] not in ("starting", "running"):
                continue
            if job["boot"] != self.boot:
                job.update(phase="ending", reason="host_restarted")
                self.persist()
            elif job["phase"] == "running" or job.get("container_id"):
                try:
                    self.runtime.verify(job)
                except (OSError, RuntimeError, subprocess.SubprocessError, ValueError):
                    job.update(phase="ending", reason="runtime_failed")
                    self.persist()
                    self.cleanup_ending(key)

    def persist(self):
        if any("account_phase" in job for job in self.jobs.values()):
            throwaway.durable_save(self.path, self.jobs)
        else:
            save(self.path, self.jobs)

    def claimed_by_another(self, person, uid, records):
        """Whether the account is also someone else's. A removed seat counts: its home keeps their sign-ins."""
        if any(s["uid"] == uid and s["person"] != person for s in records):
            return True
        for owner, login in (self.config.get("runner") or {}).get("accounts", {}).items():
            if owner == person:
                continue
            try:
                if pwd.getpwnam(login).pw_uid == uid:
                    return True
            except KeyError:
                continue
        return False

    def accept(self, offer, size, policy, seats, records=None):
        """`seats` are those in service. `records` is every seat the host holds, removed ones included."""
        records = seats if records is None else records
        key = hashlib.sha256(json.dumps([offer["id"], offer["offerId"]]).encode()).hexdigest()
        if key in self.jobs or timestamp(offer["deadline"]) <= self.now():
            return
        cfg = self.config["runner"]
        raw = base64.b64decode(offer["bodyBase64"], validate=True)
        header = "relay/v1\nPOST\n/relay/v1/pool/sandboxes\n{}\n{}\n{}\n".format(
            offer["machineId"], offer["counter"], offer["sentAt"])
        Ed25519PublicKey.from_public_bytes(base64.b64decode(offer["publicKey"], validate=True)).verify(
            base64.b64decode(offer["signature"], validate=True), header.encode() + raw)
        body = json.loads(raw)
        control = offer_mode(body, cfg, policy)
        digest = body["image"]
        host = self.config["limits"]
        if body["hostId"] != host["id"] or policy["limits"]["id"] != host["id"] or body["size"] != size:
            return
        if not re.fullmatch(r"sha256:[0-9a-f]{64}", digest) or digest not in cfg["images"]:
            return
        if not allows_image(self.machine_policy, digest):
            return
        if sum(j["size"] == size for j in self.jobs.values()) >= min(
                policy["limits"]["sandbox_slots"].get(size, 0), host["sandbox_slots"].get(size, 0)):
            return
        limits = policy["sizes"].get(size)
        ceiling = self.config["sizes"].get(size)
        if not limits or not ceiling or not 0 < limits["cpu"] <= ceiling["cpu"]:
            return
        def capacity(value):
            if not re.fullmatch(r"[1-9][0-9]{0,8}[KMG]", value):
                raise ValueError("Invalid sandbox ceiling")
            return int(value[:-1]) * 1024 ** ("KMG".index(value[-1]) + 1)
        if any(capacity(limits[k]) > capacity(ceiling[k]) for k in ("disk", "memory")):
            return
        if control is None:
            self.reject(key, offer, size, "not_offered")
            return
        person = offer["personId"]
        accounts = cfg.get("accounts", {})
        seat = next((s for s in seats if s["person"] == person), None)
        if self.personal_owner is not None:
            if person != self.personal_owner or os.getuid() == 0 or os.getuid() != os.geteuid():
                return
            account = pwd.getpwuid(os.getuid())
            seat = {"name": account.pw_name, "uid": account.pw_uid}
        elif not seat:
            login = accounts.get(person)
            if login:
                try:
                    account = pwd.getpwnam(login)
                except KeyError:
                    pass
                else:
                    if account.pw_uid >= 1000:
                        seat = {"name": account.pw_name, "uid": account.pw_uid}
        if seat and self.personal_owner is None and seat["name"].startswith("br-sbx-"):
            seat = None
        if (seat and self.personal_owner is None and (self.sign_ins or control == OUTSIDE)
                and self.claimed_by_another(person, seat["uid"], records)):
            seat = None
        queue_policy = policy.get("queuePolicy")
        local_time = seconds(cfg.get("time_limit"))
        local_idle = seconds(cfg.get("idle_limit"))
        if queue_policy is None and (local_time is None or local_idle is None):
            raise ValueError("The host must set run and idle limits when the relay omits queuePolicy")
        runtime = queue_policy or {}
        if (self.personal_owner is None and not seat and control == OUTSIDE
                and cfg.get("noSeatBookings") == "on"
                and policy["limits"].get("noSeatBookings") == "on"):
            seat = throwaway.reserve(self.path.parent, cfg, size, records)
            if seat is None:
                self.reject(key, offer, size, "sandbox_account_unavailable")
                return
        if not seat or not seat.get("ready", True):
            self.reject(key, offer, size, "member_account_missing")
            return
        self.jobs[key] = dict(id=offer["id"], offer=offer["offerId"], login=seat["name"], person=offer["personId"],
                              uid=seat["uid"], idle_limit=lower_limit(local_idle, seconds(runtime.get("idle_limit"))),
                              time_limit=lower_limit(local_time, seconds(runtime.get("time_limit"))),
                              size=size, limits=policy["sizes"][size], image=cfg["images"][digest]+"@"+digest,
                              name="banneret-"+key, origin=self.config["origin"], boot=self.boot, phase="offer",
                              machine=None, reason=None, until=self.now()+180, idle=self.now(),
                              control=control)
        if self.personal_owner is not None:
            self.jobs[key]["personal"] = host["id"]
            self.jobs[key]["network_allow"] = self.network_allow
        if control == OUTSIDE:
            self.jobs[key].update(requesting_machine=offer["machineId"], requesting_key=offer["publicKey"])
        if "throwaway" in seat:
            self.jobs[key].update(throwaway=seat["throwaway"], account_phase="reserved")
        if control == INSIDE and self.sign_ins:
            self.jobs[key]["sign_ins"] = self.sign_ins
        # Read from the signed request, so only the booking's owner can turn the duty loop on.
        if control == INSIDE and body.get("dutyRuns") is True:
            self.jobs[key]["duty_runs"] = True
        if queue_policy is not None:
            self.jobs[key]["host_time_limit"] = local_time
        self.persist()

    def reject(self, key, offer, size, reason):
        self.jobs[key] = dict(id=offer["id"], offer=offer["offerId"], size=size, phase="offer",
                              reason=reason, machine=None)
        self.persist()

    def clean(self, job):
        if "login" not in job:
            return  # A rejected offer has no account or container to clean.
        match job.get("account_phase"):
            case None:
                self.runtime.clean(job)
                return
            case "ready":
                throwaway.start_manager(job)
                self.runtime.clean(job)
            case "reserved" | "removing":
                pass
            case _:
                raise RuntimeError("Unknown sandbox account phase")
        job["account_phase"] = "removing"
        self.persist()
        throwaway.remove(job)

    def retry_cleanup(self, sandbox_id, offer_id):
        for key, job in self.jobs.items():
            if (job["id"], job["offer"], job["phase"]) != (sandbox_id, offer_id, "quarantined"):
                continue
            self.clean(job)
            if job["stale"]:
                del self.jobs[key]
            else:
                job.update(phase="report_outcome", outcome="ended")
            self.persist()
            if key in self.jobs:
                self.step(key, [])
            return
        raise ValueError("No quarantined slot matches this sandbox and offer")

    def facts(self, facts, configured):
        for size, slots in configured.items():
            count = sum(j["size"] == size for j in self.jobs.values())
            cpu = self.config["sizes"].get(size, {}).get("cpu", 0)
            facts["contention"]["freeSlots"][size] = max(0, slots-count) if cpu > 0 else 0
        facts["running"] = [j["id"] for j in self.jobs.values() if j["phase"]=="running"]

    def end_accounts(self, logins, records=()):
        """End the bookings of seats being removed, and those holding sign-ins from an account that
        is now also someone else's. The next step cleans them up as any other."""
        for job in self.jobs.values():
            if "login" not in job or "throwaway" in job:
                continue
            shared = (job.get("sign_ins") and not job.get("personal")
                      and self.claimed_by_another(job["person"], job["uid"], records))
            if job["login"] not in logins and not shared:
                continue
            if job["phase"] == "offer" and job["reason"] is None:
                job["reason"] = "member_account_missing"
            elif job["phase"] in ("starting", "running"):
                job.update(phase="ending", reason="cancelled")
            else:
                continue
            self.persist()

    def retire_personal_host(self):
        for key, job in list(self.jobs.items()):
            if job["phase"] == "quarantined":
                continue
            if job.get("name"):
                job["phase"] = "stale"
                self.persist()
                self.cleanup_ending(key)
            else:
                del self.jobs[key]
                self.persist()

    def send(self, j, state, **extra):
        try:
            machine = None if j.get("personal") and state != "running" else j["machine"]
            return self.report("sandboxes/"+quote(j["id"], safe="")+"/state",
                               dict(offerId=j["offer"], state=state, machineId=machine, reason=j["reason"], **extra))
        except HTTPError as error:
            if error.code not in (403, 409):
                raise
            current = json.load(error).get("current", {})
            if current.get("sandboxId") != j["id"]:
                raise
            if current.get("offerId") != j["offer"]:
                j["phase"] = "stale"
            elif current["state"] == state:
                return current
            elif current["state"] == "ending":
                j["phase"] = "ending"
            else:
                raise
            self.persist()

    def expire(self, job):
        deadline = job["until"]
        if deadline is None or self.now() < deadline:
            return False
        startup_timeout = job["phase"] == "starting" and deadline != job.get("host_until")
        job.update(phase="ending", reason="startup_timeout" if startup_timeout else "expired")
        return True

    def step(self, key, directives, flags=()):
        j = self.jobs[key]
        now = self.now()
        directive = next((d for d in directives if (d["sandboxId"], d["offerId"]) == (j["id"],j["offer"])), {})
        if j["phase"] == "offer":
            reply = self.send(j, "starting")
            if j["phase"] == "stale":
                del self.jobs[key]
                self.persist()
                return
            if j["reason"] is not None and (reply or j["phase"] == "ending"):
                j.update(phase="report_cleanup", outcome="ended")
                self.persist()
            elif reply:
                j["phase"]="starting"
                self.persist()
        if j["phase"] in ("starting", "running"):
            if j["boot"] != self.boot or directive.get("action") == "cancel":
                j.update(phase="ending", reason="host_restarted" if j["boot"] != self.boot else "cancelled")
            elif not self.expire(j) and j["phase"] == "running" and directive.get("action") == "extend":
                proposed = timestamp(directive["endsAt"])
                j["until"] = lower_limit(proposed, j.get("host_until"))
                self.persist()
                if not self.expire(j):
                    applied = directive["endsAt"] if j["until"] == proposed else (
                        datetime.fromtimestamp(j["until"], timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
                    )
                    try:
                        self.send(j, "running", endsAt=applied)
                    except (URLError, TimeoutError):
                        if not self.expire(j):
                            raise
            self.persist()
        if j["phase"] == "starting":
            if j.get("host_time_limit") is not None and "host_until" not in j:
                j["host_until"] = now + j["host_time_limit"]
                j["until"] = lower_limit(j["until"], j["host_until"])
                self.persist()
            try:
                if j.get("account_phase") == "reserved":
                    throwaway.provision(j)
                    j["account_phase"] = "ready"
                    self.persist()
                missing = self.runtime.start(j)
                if j.get("sign_ins"):
                    j["missing_sign_ins"] = missing
                self.persist()
                machine=self.runtime.machine(j)
            except (OSError, RuntimeError, subprocess.SubprocessError, ValueError):
                j.update(phase="ending",reason="startup_failed")
            else:
                if not self.expire(j) and machine:
                    j["machine"]=machine
                    sign_ins = (
                        {"missingSignIns": j.get("missing_sign_ins", [])}
                        if j.get("control") != OUTSIDE and "missing_sign_ins" in flags else {}
                    )
                    if "throwaway" in j and "sandbox_control" in flags:
                        sign_ins["temporaryAccount"] = True
                    reply=self.send(j,"running", **sign_ins)
                    if reply:
                        relay_until = timestamp(reply["endsAt"]) if reply.get("endsAt") is not None else None
                        limit = j["time_limit"]
                        effective_until = now + limit if limit is not None else None
                        if "host_time_limit" in j:
                            until = lower_limit(relay_until, effective_until, j.get("host_until"))
                        else:
                            until = relay_until if relay_until is not None else effective_until
                        j.update(phase="running", idle=now, until=until)
            self.persist()
        if j["phase"] == "running" and not self.expire(j):
            try:
                if j.get("personal"):
                    self.runtime.verify(j)
                if j.get("control") == OUTSIDE and self.outside_activity is not None:
                    j["idle"], idle = self.outside_activity.idle(j["id"], j["idle"], j["idle_limit"], now)
                    if idle:
                        j.update(phase="ending", reason="idle_limit")
                elif self.runtime.has_work(j):
                    j["idle"]=now
                elif j["idle_limit"] is not None and now-j["idle"] >= j["idle_limit"]:
                    j.update(phase="ending", reason="idle_limit")
            except (OSError, RuntimeError, subprocess.SubprocessError, ValueError):
                j.update(phase="ending",reason="runtime_failed")
            self.persist()
        if j["phase"] in ("ending", "stale"):
            self.cleanup_ending(key)
        if j.get("phase")=="report_cleanup" and self.send(j,"ending"):
            j["phase"]="report_outcome"
            self.persist()
        if j.get("phase")=="report_outcome":
            if self.send(j,j["outcome"]):
                if j["outcome"]=="ended":
                    del self.jobs[key]
                else:
                    j["phase"]="quarantined"
                self.persist()


    def cleanup_ending(self, key):
        job = self.jobs[key]
        if self.outside_activity is not None:
            self.outside_activity.forget(job["id"])
        stale = job["phase"] == "stale"
        try:
            self.clean(job)
        except (OSError, RuntimeError, subprocess.SubprocessError, ValueError):
            outcome = "cleanup_failed"
        else:
            outcome = "ended"
        if stale and outcome == "ended":
            del self.jobs[key]
        else:
            job.update(phase="quarantined" if stale else "report_cleanup", outcome=outcome, stale=stale)
        self.persist()
