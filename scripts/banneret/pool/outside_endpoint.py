"""Private TLS endpoint for proof of control of a running outside sandbox."""
import base64
import hashlib
import ipaddress
import json
import re
import secrets
import socket
import ssl
import subprocess
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

PREFIX = "/outside/v1/"
CHALLENGE_SECONDS = 15
CLOCK_SKEW_SECONDS = 5
IDLE_SECONDS = 1.5
CONNECTION_SECONDS = 8
MAX_REQUESTS = 16
MAX_CHALLENGES = 256
ID = re.compile(r"[A-Za-z0-9._-]{1,128}")
HEX = re.compile(r"[0-9a-f]{64}")
TIMESTAMP = re.compile(r"[0-9]{1,12}")
# A valid public key gives unknown bookings the same signature-verification path.
UNKNOWN_BOOKING_KEY = base64.b64encode(bytes.fromhex(
    "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a"
)).decode("ascii")
PRIVATE_NETWORKS = tuple(map(ipaddress.ip_network, (
    "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "100.64.0.0/10", "fc00::/7",
)))


class Refused(Exception):
    pass


def signing_context(origin, fingerprint, booking):
    return (origin, fingerprint, booking["bookingId"], booking["requestingMachineId"],
            booking["sandboxMachineId"])


def request_signing_input(origin, fingerprint, request):
    return "\n".join((
        "banneret-outside/v1/challenge", *signing_context(origin, fingerprint, request),
        request["requestedAt"], request["requestNonce"],
    )).encode("ascii")


def signing_input(origin, fingerprint, challenge):
    return "\n".join((
        "banneret-outside/v1/connect", *signing_context(origin, fingerprint, challenge),
        challenge["target"], challenge["nonce"],
    )).encode("ascii")


def tool_signing_input(origin, fingerprint, challenge, operation):
    digest = hashlib.sha256(operation.encode("utf-8")).hexdigest()
    return b"banneret-outside/v1/tool\n" + signing_input(origin, fingerprint, challenge) + b"\n" + digest.encode("ascii")


class ToolActivity:
    """A booking is idle, running one tool, or closed to tools."""

    def __init__(self):
        self.lock = threading.Lock()
        self.running = set()
        self.closed = set()
        self.finished = {}

    def begin(self, booking):
        with self.lock:
            if booking in self.closed or booking in self.running:
                raise Refused()
            self.running.add(booking)

    def finish(self, booking, now):
        with self.lock:
            self.running.discard(booking)
            if booking not in self.closed:
                self.finished[booking] = now

    def idle(self, booking, since, limit, now):
        with self.lock:
            last = max(since, self.finished.get(booking, since))
            expired = booking not in self.running and limit is not None and now - last >= limit
            if expired:
                self.closed.add(booking)
                self.finished.pop(booking, None)
            return last, expired

    def forget(self, booking):
        with self.lock:
            self.finished.pop(booking, None)
            self.closed.discard(booking)


def verify_signature(public_key, signature, payload):
    if not isinstance(signature, str) or len(signature) != 88:
        raise Refused()
    try:
        key = Ed25519PublicKey.from_public_bytes(base64.b64decode(public_key, validate=True))
        key.verify(base64.b64decode(signature, validate=True), payload)
    except (InvalidSignature, ValueError) as error:
        raise Refused() from error


class BookingProof:
    def __init__(self, path, boot, origin, fingerprint, probe, now=time.time, *, tool=None, activity=None, authorize=None):
        self.path, self.boot = path, boot
        self.origin, self.fingerprint = origin, fingerprint
        self.probe, self.now = probe, now
        self.tool, self.activity, self.authorize = tool, activity, authorize
        self.pending = {}
        self.seen_requests = {}
        self.lock = threading.Lock()

    def booking(self, booking_id, source):
        if not isinstance(booking_id, str) or not ID.fullmatch(booking_id):
            raise Refused()
        if not isinstance(source, str) or not ID.fullmatch(source):
            raise Refused()
        jobs = json.loads(self.path.read_text()) if self.path.exists() else {}
        matching = [job for job in jobs.values() if
                    job["id"] == booking_id and job.get("boot") == self.boot
                    and job.get("control") == "outside" and job["phase"] == "running"
                    and job.get("requesting_machine") == source
                    and isinstance(job.get("machine"), str) and ID.fullmatch(job["machine"])
                    and isinstance(job.get("container_id"), str) and HEX.fullmatch(job["container_id"])
                    and (job["until"] is None or self.now() < job["until"])]
        if len(matching) != 1:
            raise Refused()
        return matching[0]

    def issue(self, request):
        booking_id, source, sandbox = (request.get(key) for key in
                                       ("bookingId", "requestingMachineId", "sandboxMachineId"))
        if any(not isinstance(value, str) or not ID.fullmatch(value) for value in (booking_id, source, sandbox)):
            raise Refused()
        requested_at, request_nonce = request.get("requestedAt"), request.get("requestNonce")
        if (not isinstance(requested_at, str) or not TIMESTAMP.fullmatch(requested_at)
                or not isinstance(request_nonce, str) or not HEX.fullmatch(request_nonce)):
            raise Refused()
        expires = int(requested_at) + CHALLENGE_SECONDS
        now = self.now()
        if now >= expires or int(requested_at) > now + CLOCK_SKEW_SECONDS:
            raise Refused()
        try:
            job = self.booking(booking_id, source)
        except Refused:
            job = None
        # The lookup result affects neither the response nor whether we try one signature verification.
        verify_signature(job["requesting_key"] if job else UNKNOWN_BOOKING_KEY,
                         request.get("signature"), request_signing_input(self.origin, self.fingerprint, request))
        if job is None or sandbox != job["machine"]:
            raise Refused()
        with self.lock:
            now = self.now()
            self.pending = {nonce: item for nonce, item in self.pending.items() if item[0] > now}
            self.seen_requests = {key: expiry for key, expiry in self.seen_requests.items() if expiry > now}
            request_key = (booking_id, request_nonce)
            if (now >= expires or request_key in self.seen_requests
                    or len(self.seen_requests) >= MAX_CHALLENGES * 4 or len(self.pending) >= MAX_CHALLENGES
                    or any(item[1]["bookingId"] == booking_id for item in self.pending.values())):
                raise Refused()
            nonce = secrets.token_hex(32)
            challenge = dict(bookingId=booking_id, requestingMachineId=source,
                             sandboxMachineId=sandbox, target=self.target(job, nonce), nonce=nonce)
            self.seen_requests[request_key] = expires
            self.pending[nonce] = (now + CHALLENGE_SECONDS, challenge)
            return challenge

    def prove(self, request):
        nonce = request.get("nonce")
        signature = request.get("signature")
        if not isinstance(nonce, str) or not HEX.fullmatch(nonce) or not isinstance(signature, str):
            raise Refused()
        with self.lock:
            pending = self.pending.pop(nonce, None)
        if pending is None or self.now() >= pending[0]:
            raise Refused()
        challenge = pending[1]
        booking_id, source = challenge["bookingId"], challenge["requestingMachineId"]
        job = self.booking(booking_id, source)
        self.check_target(challenge, job)
        result = {"bookingId": booking_id, "sandboxMachineId": job["machine"]}
        if "operation" not in request:
            verify_signature(job["requesting_key"], signature,
                             signing_input(self.origin, self.fingerprint, challenge))
            self.probe(job)
            self.check_target(challenge, self.booking(booking_id, source))
            return result
        operation = request["operation"]
        if self.tool is None or self.activity is None or not isinstance(operation, str):
            raise Refused()
        if not 0 < len(operation.encode("utf-8")) <= 8192:
            raise Refused()
        verify_signature(job["requesting_key"], signature,
                         tool_signing_input(self.origin, self.fingerprint, challenge, operation))
        if self.authorize is not None and not self.authorize(operation):
            raise Refused()
        if operation == '{"kind":"check"}':
            self.probe(job)
            self.check_target(challenge, self.booking(booking_id, source))
            result["tool"] = {"ok": True, "output": ""}
            return result
        self.activity.begin(booking_id)
        try:
            self.probe(job)
            self.check_target(challenge, self.booking(booking_id, source))
            result["tool"] = self.tool(job, operation)
            return result
        finally:
            self.activity.finish(booking_id, self.now())

    @staticmethod
    def target(job, nonce):
        return hashlib.sha256(f"{job['container_id']}\n{nonce}".encode("ascii")).hexdigest()

    def check_target(self, challenge, job):
        if challenge["target"] != self.target(job, challenge["nonce"]) or challenge["sandboxMachineId"] != job["machine"]:
            raise Refused()


class _Handler(BaseHTTPRequestHandler):
    server_version = "Banneret"
    sys_version = ""

    def version_string(self):
        return self.server_version

    def send_error(self, code, message=None, explain=None):
        error = {403: "forbidden", 404: "not_found", 503: "unavailable"}.get(code, "bad_request")
        self.reply(code, {"error": error})

    def log_message(self, *_):
        pass

    def do_POST(self):
        operations = {PREFIX + "challenge": self.server.proof.issue, PREFIX + "connect": self.server.proof.prove}
        run = operations.get(self.path)
        if run is None:
            self.send_error(404)
            return
        try:
            length = int(self.headers.get("Content-Length", "-1"))
            limit = 32768 if self.path == PREFIX + "connect" and self.server.proof.tool is not None else 2048
            if not 0 < length <= limit or self.headers.get("Transfer-Encoding"):
                raise Refused()
            try:
                raw = self.rfile.read(length)
            except OSError:
                return
            request = json.loads(raw)
            if not isinstance(request, dict):
                raise Refused()
            response = run(request)
        except (Refused, KeyError, TypeError, ValueError):
            self.send_error(403)
            return
        except (RuntimeError, OSError, subprocess.SubprocessError):
            self.send_error(503)
            return
        self.reply(200, response)

    def reply(self, status, response):
        raw = json.dumps(response, separators=(",", ":")).encode("ascii")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        try:
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(raw)
        except OSError:
            pass


class _Server(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, address, tls, proof, *, idle_seconds=IDLE_SECONDS, connection_seconds=CONNECTION_SECONDS):
        self.tls, self.proof = tls, proof
        self.idle_seconds, self.connection_seconds = idle_seconds, connection_seconds
        self.slots = threading.BoundedSemaphore(MAX_REQUESTS)
        if ":" in address[0]:
            self.address_family = socket.AF_INET6
        super().__init__(address, _Handler)

    def process_request(self, connection, address):
        if not self.slots.acquire(blocking=False):
            self.shutdown_request(connection)
            return
        try:
            super().process_request(connection, address)
        except BaseException:
            self.slots.release()
            raise

    def process_request_thread(self, connection, address):
        try:
            with self.tls.wrap_socket(connection, server_side=True, do_handshake_on_connect=False) as secured:
                secured.settimeout(self.idle_seconds)
                deadline = threading.Timer(self.connection_seconds, self.expire_connection, args=(secured,))
                deadline.start()
                try:
                    secured.do_handshake()
                    super().process_request_thread(secured, address)
                finally:
                    deadline.cancel()
        except OSError:
            self.shutdown_request(connection)
        finally:
            self.slots.release()

    @staticmethod
    def expire_connection(connection):
        try:
            connection.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass


def root_file(value, *, private=False):
    path = Path(value)
    if not path.is_absolute() or path.resolve(strict=True) != path:
        raise ValueError("Outside endpoint TLS files need absolute, resolved paths")
    if (not path.is_file() or path.stat().st_uid != 0
            or path.stat().st_mode & (0o077 if private else 0o022)
            or any(parent.stat().st_uid != 0 or parent.stat().st_mode & 0o022 for parent in path.parents)):
        raise ValueError("Outside endpoint TLS files must be controlled by root")
    return path


def endpoint(config, directory, boot, probe, *, tool=None, activity=None, authorize=None):
    if config is None:
        return None
    address = ipaddress.ip_address(config["bind"])
    if not any(address in network for network in PRIVATE_NETWORKS):
        raise ValueError("Outside control must bind to a private network address")
    origin = config["origin"]
    parsed = urlsplit(origin)
    if (parsed.scheme != "https" or not parsed.hostname or parsed.username is not None
            or parsed.path or parsed.query or parsed.fragment or origin != f"https://{parsed.netloc}"
            or not re.fullmatch(r"[a-z0-9.\[\]:-]+", parsed.netloc)):
        raise ValueError("Use a canonical HTTPS origin for outside control")
    port = config.get("port", 443)
    if type(port) is not int or not 1 <= port <= 65535:
        raise ValueError("Invalid outside control port")
    cert = root_file(config["certificate"])
    key = root_file(config["key"], private=True)
    leaf = cert.read_text().split("-----END CERTIFICATE-----", 1)[0] + "-----END CERTIFICATE-----"
    fingerprint = hashlib.sha256(ssl.PEM_cert_to_DER_cert(leaf)).hexdigest()
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.minimum_version = ssl.TLSVersion.TLSv1_2
    tls.load_cert_chain(cert, key)
    proof = BookingProof(directory / "bookings.json", boot, origin, fingerprint, probe,
                         tool=tool, activity=activity, authorize=authorize)
    return _Server((str(address), port), tls, proof)


def start(server):
    threading.Thread(target=server.serve_forever, name="outside-control", daemon=True).start()
    return dict(origin=server.proof.origin, certificateSha256=server.proof.fingerprint)
