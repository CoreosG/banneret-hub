"""Attended live-tool records signed by the enrolled pool host."""
import base64
import binascii
import json
import os
import re
import stat
from datetime import datetime

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from outside_endpoint import root_file

DOMAIN = b"banneret-outside/attended/v1\n"
RUN_ID = re.compile(r"pool-host-[a-f0-9]{32}")
ATTENDED_OPERATION = '{"kind":"list","path":"."}'


def host_key(credential):
    return Ed25519PrivateKey.from_private_bytes(base64.b64decode(credential["key"], validate=True))


def sign_proof(key, body):
    payload = json.dumps(body, separators=(",", ":"), sort_keys=True)
    return dict(payload=payload, signature=base64.b64encode(key.sign(DOMAIN + payload.encode())).decode())


def host_public_key(key):
    return base64.b64encode(key.public_key().public_bytes(
        serialization.Encoding.Raw, serialization.PublicFormat.Raw)).decode()


def verify_proof(envelope, public_key, host, relay_origin, version, run_id):
    try:
        if not RUN_ID.fullmatch(run_id):
            return False
        payload = envelope["payload"]
        public_key.verify(base64.b64decode(envelope["signature"], validate=True), DOMAIN + payload.encode())
        body = json.loads(payload)
        if (body["test"], body["result"], body["host"], body["relayOrigin"], body["hubVersion"], body["runId"]) != (
                "outside-no-seat", "passed", host, relay_origin, version, run_id):
            return False
        if not all(isinstance(body[field], str) and body[field] for field in ("bookingId", "sandboxMachineId")):
            return False
        return datetime.fromisoformat(body["at"]).tzinfo is not None
    except (AttributeError, binascii.Error, KeyError, TypeError, ValueError, InvalidSignature):
        return False


def live_proof(path, public_key, host, relay_origin, version, run_id):
    """Read the configured file again so removal or replacement takes effect on the next call."""
    try:
        checked = root_file(path)
        fd = os.open(checked, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, "rb") as file:
            info = os.fstat(file.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o022:
                return False
            raw = file.read(4097)
        if len(raw) > 4096:
            return False
        return verify_proof(json.loads(raw), public_key, host, relay_origin, version, run_id)
    except (OSError, ValueError):
        return False
