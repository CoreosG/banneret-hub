"""Durable host bookings. Container commands run through the member's user manager."""
import base64
import hashlib
import json
import pwd
import re
import stat
import subprocess
import time
from datetime import datetime, timezone
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import quote

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from relay import save

SIGN_IN_ENV = {
    "claudeAgent": "CLAUDE_CONFIG_DIR",
    "codex": "CODEX_HOME",
    "cursor": "CURSOR_DATA_DIR",
}
SIGN_IN_ROOT = "/run/banneret-sign-ins"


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
    if account.pw_uid != job["uid"] or account.pw_uid < 1000:
        raise RuntimeError("Sandbox account changed")
    return account


def sign_in_source(account, relative):
    home = Path(account.pw_dir)
    try:
        if not home.is_absolute() or home.resolve(strict=True) != home:
            return None
        source = home
        for part in ("", *relative.split("/")):
            source = source / part
            info = source.lstat()
            if info.st_uid != account.pw_uid or not stat.S_ISDIR(info.st_mode):
                return None
        return source if ":" not in str(source) else None
    except (OSError, RuntimeError):
        return None


class Podman:
    def command(self, job, *args):
        booking_account(job)
        result = subprocess.run(["systemd-run", "--user", "--machine", job["login"] + "@.host",
                                 "--quiet", "--pipe", "--wait", "--collect", "--", "/usr/bin/podman",
                                 *args], text=True, capture_output=True, timeout=45, check=True)
        return result.stdout.strip()

    def containers(self, job):
        rows = self.command(job, "ps", "-a", "--no-trunc", "--filter",
                            "label=banneret.booking=" + job["name"], "--format", "{{.ID}}")
        ids = rows.splitlines()
        if any(not re.fullmatch("[0-9a-f]{64}", cid) for cid in ids):
            raise RuntimeError("Cannot verify sandbox container IDs")
        return ids

    def start(self, job):
        sign_ins = job.get("sign_ins", {})
        containers = self.containers(job)
        if containers:
            if not sign_ins:
                return []
            destinations = self.command(job, "inspect", "--format",
                                        "{{range .Mounts}}{{println .Destination}}{{end}}",
                                        containers[0]).splitlines()
            return [provider for provider in sign_ins if f"{SIGN_IN_ROOT}/{provider}" not in destinations]
        mounts, missing = [], []
        if sign_ins:
            account = booking_account(job)
            for provider, relative in sign_ins.items():
                source = sign_in_source(account, relative)
                if source is None:
                    missing.append(provider)
                    continue
                target = f"{SIGN_IN_ROOT}/{provider}"
                mounts.extend(["--volume", f"{source}:{target}:ro,nosuid,nodev,noexec",
                               "-e", f"{SIGN_IN_ENV[provider]}={target}"])
        size = job["limits"]
        host_until = job.get("host_until")
        timeout = []
        if host_until is not None:
            remaining = int(host_until - time.time())
            if remaining <= 0:
                raise RuntimeError("Sandbox host deadline elapsed before startup")
            timeout = ["--timeout", str(remaining)]
        self.command(job, "run", "--detach", *timeout, "--pull=never", "--name", job["name"],
                     "--runtime=runsc", "--image-volume=ignore", "--security-opt=no-new-privileges",
                     "--cap-drop=ALL", "--cpus", str(size["cpu"]), "--memory", size["memory"],
                     "--storage-opt", "size=" + size["disk"], "--label", "banneret.sandbox=" + job["id"],
                     "--label", "banneret.booking=" + job["name"],
                     "-p", "127.0.0.1::3793", "-e", "BANNERET_HOME=/tmp/banneret",
                     *mounts, "--entrypoint", "banneret", job["image"], "serve", "--host", "0.0.0.0", "--port", "3793")
        return missing

    def machine(self, job):
        path = "/tmp/banneret/userdata/banneret/relays/" + hashlib.sha256(job["origin"].encode()).hexdigest()[:16] + ".json"
        script = "const fs=require('node:fs');if(fs.existsSync(process.argv[1]))process.stdout.write(fs.readFileSync(process.argv[1]))"
        data = json.loads(self.command(job, "exec", job["name"], "node", "-e", script, path) or "{}")
        if (data.get("state") == "configured" and data.get("relayOrigin") == job["origin"]
                and data.get("me", {}).get("id") == job["person"]):
            return data["machineId"]

    def has_work(self, job):
        sql = "SELECT EXISTS(SELECT 1 FROM projection_thread_sessions WHERE active_turn_id IS NOT NULL) AS busy"
        script = ("const db=new(require('node:sqlite').DatabaseSync)('/tmp/banneret/userdata/statev2.sqlite',{readOnly:true});"
                  "console.log(db.prepare(process.argv[1]).get().busy)")
        return self.command(job, "exec", job["name"], "node", "-e", script, sql) == "1"

    def clean(self, job):
        ids = self.containers(job)
        if ids:
            self.command(job, "rm", "--force", "--volumes", "--ignore", *ids)
        if self.containers(job):
            raise RuntimeError("Container still present")


class Bookings:
    def __init__(self, directory, config, runtime, report, boot, now=time.time):
        self.path = directory / "bookings.json"
        self.jobs = json.loads(self.path.read_text()) if self.path.exists() else {}
        self.config, self.runtime, self.report, self.boot, self.now = config, runtime, report, boot, now
        self.sign_ins = (config.get("runner") or {}).get("sign_ins", {})
        if not isinstance(self.sign_ins, dict) or any(
                provider not in SIGN_IN_ENV or not isinstance(path, str) or any(
                    part in (".", "..") or not re.fullmatch(r"[a-zA-Z0-9._-]+", part) for part in path.split("/")
                ) for provider, path in self.sign_ins.items()):
            raise ValueError("runner.sign_ins must map built-in providers to directories relative to the seat home")

    def persist(self):
        save(self.path, self.jobs)

    def accept(self, offer, size, policy, seats):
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
        digest = body["image"]
        host = self.config["limits"]
        if body["hostId"] != host["id"] or policy["limits"]["id"] != host["id"] or body["size"] != size:
            return
        if not re.fullmatch(r"sha256:[0-9a-f]{64}", digest) or digest not in cfg["images"]:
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
        person = offer["personId"]
        accounts = cfg.get("accounts", {})
        seat = next((s for s in seats if s["person"] == person), None)
        if not seat:
            login = accounts.get(person)
            if login:
                try:
                    account = pwd.getpwnam(login)
                except KeyError:
                    pass
                else:
                    if account.pw_uid >= 1000:
                        seat = {"name": account.pw_name, "uid": account.pw_uid}
        if seat and self.sign_ins:
            other_logins = {login for owner, login in accounts.items() if owner != person}
            other_logins.update(s["name"] for s in seats if s["person"] != person)
            for login in other_logins:
                try:
                    other = pwd.getpwnam(login)
                except KeyError:
                    continue
                if other.pw_uid == seat["uid"]:
                    seat = None
                    break
        if not seat or not seat.get("ready", True):
            self.jobs[key] = dict(id=offer["id"], offer=offer["offerId"], size=size, phase="offer",
                                  reason="member_account_missing", machine=None)
            self.persist()
            return
        queue_policy = policy.get("queuePolicy")
        local_time = seconds(cfg.get("time_limit"))
        local_idle = seconds(cfg.get("idle_limit"))
        if queue_policy is None and (local_time is None or local_idle is None):
            raise ValueError("The host must set run and idle limits when the relay omits queuePolicy")
        runtime = queue_policy or {}
        self.jobs[key] = dict(id=offer["id"], offer=offer["offerId"], login=seat["name"], person=offer["personId"],
                              uid=seat["uid"], idle_limit=lower_limit(local_idle, seconds(runtime.get("idle_limit"))),
                              time_limit=lower_limit(local_time, seconds(runtime.get("time_limit"))),
                              size=size, limits=policy["sizes"][size], image=cfg["images"][digest]+"@"+digest,
                              name="banneret-"+key, origin=self.config["origin"], boot=self.boot, phase="offer",
                              machine=None, reason=None, until=self.now()+180, idle=self.now())
        if self.sign_ins:
            self.jobs[key]["sign_ins"] = self.sign_ins
        if queue_policy is not None:
            self.jobs[key]["host_time_limit"] = local_time
        self.persist()

    def retry_cleanup(self, sandbox_id, offer_id):
        for key, job in self.jobs.items():
            if (job["id"], job["offer"], job["phase"]) != (sandbox_id, offer_id, "quarantined"):
                continue
            self.runtime.clean(job)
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

    def send(self, j, state, **extra):
        try:
            return self.report("sandboxes/"+quote(j["id"], safe="")+"/state",
                               dict(offerId=j["offer"], state=state, machineId=j["machine"], reason=j["reason"], **extra))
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
            if j.get("reason") == "member_account_missing" and (reply or j["phase"] == "ending"):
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
                if "missing_sign_ins" not in j:
                    missing = self.runtime.start(j)
                    if j.get("sign_ins"):
                        j["missing_sign_ins"] = missing
                        self.persist()
                machine=self.runtime.machine(j)
            except (RuntimeError, subprocess.SubprocessError, ValueError):
                j.update(phase="ending",reason="startup_failed")
            else:
                if not self.expire(j) and machine:
                    j["machine"]=machine
                    sign_ins = (
                        {"missingSignIns": j.get("missing_sign_ins", [])}
                        if "missing_sign_ins" in flags else {}
                    )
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
                if self.runtime.has_work(j):
                    j["idle"]=now
                elif j["idle_limit"] is not None and now-j["idle"] >= j["idle_limit"]:
                    j.update(phase="ending", reason="idle_limit")
            except (RuntimeError, subprocess.SubprocessError):
                j.update(phase="ending",reason="runtime_failed")
            self.persist()
        if j["phase"] in ("ending","stale"):
            stale=j["phase"]=="stale"
            try:
                self.runtime.clean(j)
            except (RuntimeError, subprocess.SubprocessError):
                outcome="cleanup_failed"
            else:
                outcome="ended"
            if stale and outcome=="ended":
                del self.jobs[key]
            else:
                j.update(phase="quarantined" if stale else "report_cleanup", outcome=outcome, stale=stale)
            self.persist()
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
