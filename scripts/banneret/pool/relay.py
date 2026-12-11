"""Host credential and signed relay calls."""
import base64
import hashlib
import json
import os
import platform
import re
import stat
import tempfile
import time
from datetime import datetime, timezone
from urllib import request
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey, Ed25519PublicKey


def utc():
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def save(path, value):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False, mode="w") as out:
        json.dump(value, out)
        out.flush()
        os.fsync(out.fileno())
    os.replace(out.name, path)


class NoRedirect(request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def post(state, path, body, enrolled=False):
    return pool_post(state, "hosts/" + path, body, enrolled)


def pool_post(state, path, body, enrolled=True):
    return signed_request(state, "POST", "/relay/v1/pool/" + path, body, enrolled=enrolled)


def signed_request(state, method, target, body=None, *, enrolled=True, direct=False):
    origin = urlsplit(state["origin"])
    if (origin.scheme != "https" and not (origin.scheme == "http" and origin.hostname in
            ("localhost", "127.0.0.1", "::1"))) or origin.path or origin.query or origin.fragment or origin.username:
        raise ValueError("Use an HTTPS relay origin, or HTTP loopback for tests")
    data = json.dumps(body, separators=(",", ":")).encode() if body is not None else b""
    counter = str(time.time_ns() // 1000) if enrolled else "0"
    device = state["machineId"] if enrolled else ""
    sent = utc()
    key = Ed25519PrivateKey.from_private_bytes(base64.b64decode(state["key"]))
    message = f"relay/v1\n{method}\n{target}\n{device}\n{counter}\n{sent}\n".encode() + data
    headers = {"Content-Type": "application/json", "X-Banneret-Counter": counter,
               "X-Banneret-Sent-At": sent, "X-Banneret-Signature": base64.b64encode(key.sign(message)).decode()}
    if enrolled:
        headers.update({"X-Banneret-Device": device, "Authorization": "Bearer " + state["token"]})
    req = request.Request(state["origin"] + target, method=method, data=data if body is not None else None,
                          headers=headers)
    handlers = [NoRedirect, request.ProxyHandler({})] if direct else [NoRedirect]
    with request.build_opener(*handlers).open(req, timeout=15) as response:
        reply = response.read()
        return json.loads(reply) if reply else None


def seat_file(path, uid):
    """Read a file the seat's own account controls, as root: never follow it anywhere else."""
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except FileNotFoundError:
        return None
    with os.fdopen(fd, "rb") as file:
        info = os.fstat(file.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_uid != uid:
            raise ValueError("The seat's Hub files must be regular files the seat owns")
        return file.read(65536)


def joined_machine(saved):
    joined = json.loads(saved) if saved is not None else None
    return joined.get("machineId") if isinstance(joined, dict) else None


def seat_machine(origin, home, uid):
    """The machine the seat's Hub joined this relay as, or None. The seat's own account writes the file."""
    key_id = hashlib.sha256(origin.encode()).hexdigest()[:16]
    try:
        machine = joined_machine(seat_file(home / ".banneret/userdata/banneret/relays" / f"{key_id}.json", uid))
    except (OSError, ValueError, RecursionError):
        return None  # a seat's own broken file must not stop the host's report
    return machine if isinstance(machine, str) and re.fullmatch(r"[A-Za-z0-9_-]{1,64}", machine) else None


def add_seat_machines(rows, seats, origin, homes):
    """Names each ready seat's joined machine on its report row, so the relay can tell a seat apart."""
    accounts = {seat["person"]: seat for seat in seats}
    for row in rows:
        seat = accounts[row["personId"]]
        if row["state"] == "ready_to_join":
            machine = seat_machine(origin, homes / seat["name"], seat["uid"])
            if machine:
                row["machineId"] = machine


def revoke_seat_machine(origin, home, uid):
    """Revoke the seat Hub's machine at this host's relay, signed as that machine (its Leave).

    Returns False when the seat's Hub holds no joined machine. The origin comes from the host file.
    """
    key_id = hashlib.sha256(origin.encode()).hexdigest()[:16]
    data = home / ".banneret/userdata"
    relays = data / "banneret/relays"
    saved = seat_file(relays / f"{key_id}.json", uid)
    if saved is None:
        # A join saved under another spelling of the address would still be live.
        for other in relays.glob("*.json"):
            if joined_machine(seat_file(other, uid)) is not None:
                raise ValueError(f"The seat's Hub joined a relay at an address other than {origin}. "
                                 f"Revoke that machine, delete {other}, then run again")
    machine = joined_machine(saved)
    if machine is None:
        return False
    seed = seat_file(data / f"secrets/banneret-relay-key-{key_id}.bin", uid)
    token = seat_file(data / f"secrets/banneret-relay-token-{key_id}.bin", uid)
    # Checked here because the HTTP library repeats a bad header value in its error.
    if (not isinstance(machine, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", machine)
            or seed is None or len(seed) != 32
            or token is None or not re.fullmatch(rb"[!-~]{1,4096}", token)):
        raise ValueError("The seat's saved relay join is incomplete")
    state = dict(origin=origin, machineId=machine, key=base64.b64encode(seed).decode(), token=token.decode())
    try:
        signed_request(state, "DELETE", "/relay/v1/machines/" + machine)
    except HTTPError as error:
        with error:
            # As the Hub's own Leave: a revoked token, or a relay that no longer knows the machine, is done.
            if error.code != 404 and (error.code != 401 or json.load(error).get("error", {}).get("code")
                                      not in ("token_revoked", "unauthenticated")):
                raise
    return True


def refresh_machine_policy(state, path):
    """Fetches the company's signed machine policy and returns what this host holds of it."""
    held = json.loads(path.read_text()) if path.exists() else {}
    try:
        reply = signed_request(state, "GET", "/relay/v1/machine-policy")
    except (URLError, TimeoutError, ValueError) as error:
        # 404: no policy is published. Any failure keeps the applied one; with none yet and no
        # clear answer, nothing starts.
        unpublished = isinstance(error, HTTPError) and error.code == 404
        return held if held or unpublished else {"refused": True}
    held = receive_machine_policy(held, state, reply)
    save(path, held)
    return held


def verify_with(key, signature, message):
    Ed25519PublicKey.from_public_bytes(base64.b64decode(key, validate=True)).verify(
        base64.b64decode(signature, validate=True), message)


def rotated_key(key, origin, record):
    """The next admin key a rotation record names, when `key` signed it for this relay."""
    if not isinstance(record, str):
        raise InvalidSignature
    following, signature = record.split(" ")
    verify_with(key, signature,
                f"relay/v1/machine-policy/key-rotation\n{origin}\n{key}\n{following}\n".encode())
    return following


def supported_limits(limits):
    """The limits a Hub enforces. A host enforces none of them, but refuses what a Hub would."""
    if not isinstance(limits, dict) or not set(limits) <= {"worktreeLayoutCommands", "providers"}:
        return False
    if "worktreeLayoutCommands" in limits and type(limits["worktreeLayoutCommands"]) is not bool:
        return False
    providers = limits.get("providers", {"allowedDrivers": ["any"]})
    if not isinstance(providers, dict) or set(providers) != {"allowedDrivers"}:
        return False
    drivers = providers["allowedDrivers"]
    return isinstance(drivers, list) and bool(drivers) and all(isinstance(driver, str) for driver in drivers)


def receive_machine_policy(held, state, reply):
    """A policy that fails verification keeps the applied one and marks the record refused. One signed
    with the next key of a valid rotation record applies, and the host keeps that key from then on."""
    try:
        data = base64.b64decode(reply["document"], validate=True)
        message = f"relay/v1/machine-policy\n{state['origin']}\n".encode() + data
        joined = state["machinePolicyPublicKey"]
        # A new join with another key starts from that key again.
        key = held["publicKey"] if held.get("joinKey") == joined else joined
        try:
            verify_with(key, reply["signature"], message)
        except InvalidSignature:
            key = rotated_key(key, state["origin"], reply.get("keyRotation"))
            verify_with(key, reply["signature"], message)
        document = json.loads(data)
        revision, images = document["revision"], document.get("sandboxImages")
        if (not set(document) <= {"schemaVersion", "revision", "sandboxImages", "limits"}
                or "limits" in document and not supported_limits(document["limits"])
                or document["schemaVersion"] != 1 or type(revision) is not int or revision < 1
                or "sandboxImages" in document and not (isinstance(images, list) and images and all(
                    re.fullmatch(r"sha256:[0-9a-f]{64}", image) for image in images))):
            raise ValueError("Unsupported machine policy")
        fingerprint = "sha256:" + hashlib.sha256(data).hexdigest()
        applied = held.get("revision", 0)
        if revision < applied or revision == applied and fingerprint != held["fingerprint"]:
            raise ValueError("Older machine policy")
    except (InvalidSignature, KeyError, TypeError, ValueError):
        return {**held, "refused": True}
    rotated = {} if key == joined else dict(joinKey=joined, publicKey=key)
    return dict(revision=revision, fingerprint=fingerprint, images=images, **rotated)


def allows_image(held, digest):
    return not held.get("refused") and (held.get("images") is None or digest in held["images"])


def join(file, origin, host, version):
    if host.startswith("personal-"):
        raise ValueError("Shared pool host IDs cannot start with personal-")
    if file.exists():
        state = json.loads(file.read_text())
        if (origin, host) != (state["origin"], state["host"]):
            raise ValueError("Credential belongs to another host or relay")
        if "token" in state:
            return
    else:
        key = Ed25519PrivateKey.generate()
        seed = key.private_bytes(serialization.Encoding.Raw, serialization.PrivateFormat.Raw,
                                 serialization.NoEncryption())
        public = key.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
        state = dict(origin=origin, host=host, key=base64.b64encode(seed).decode())
        start = post(state, "enroll/start", dict(publicKey=base64.b64encode(public).decode(),
                     machine=dict(environmentId=host, label=host, kind="server", hostname=platform.node(),
                                  os=platform.system(), hubVersion=version, policyFingerprint=None,
                                  sandbox=dict(enabled=False, image=None))))
        state["pairing"] = start
        save(file, state)
    pairing = state["pairing"]
    print("Founder confirmation:", pairing["browserUrl"], pairing["confirmCode"], flush=True)
    while True:
        reply = post(state, "enroll/poll", {"pairingId": pairing["pairingId"]})
        if reply["state"] == "approved":
            state.update(token=reply["token"], machineId=reply["machineId"])
            if "machinePolicyPublicKey" in reply:
                state["machinePolicyPublicKey"] = reply["machinePolicyPublicKey"]
            del state["pairing"]
            save(file, state)
            return
        if reply["state"] not in ("pending", "awaiting_approval"):
            file.unlink()
            raise ValueError("Pairing " + reply["state"])
        time.sleep(max(0.1, reply["retryAfterMs"] / 1000))
