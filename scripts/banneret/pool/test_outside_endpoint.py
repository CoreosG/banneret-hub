import base64
import hashlib
import json
import runpy
import secrets
import socket
import ssl
import subprocess
import tempfile
import threading
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock
from urllib.error import HTTPError
from urllib.request import build_opener, HTTPSHandler, Request

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from outside_endpoint import (BookingProof, Refused, ToolActivity, _Server, request_signing_input,
                              signing_input, tool_signing_input)
from outside_proof import ATTENDED_OPERATION, sign_proof, verify_proof


class OutsideEndpointTest(unittest.TestCase):
    def test_running_booking_checks_owner_certificate_target_and_one_use_proof(self):
        with tempfile.TemporaryDirectory() as folder:
            # The sandbox tool refuses a workspace behind a symlink, and the macOS temporary folder is one.
            self.exercise(Path(folder).resolve())

    def exercise(self, dir):
        key = Ed25519PrivateKey.generate()
        jobs_path = dir / "bookings.json"
        cert, private = dir / "certificate.pem", dir / "key.pem"
        subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
                        "-subj", "/CN=localhost", "-addext", "subjectAltName=IP:127.0.0.1",
                        "-keyout", private, "-out", cert], check=True, capture_output=True, timeout=15)
        digest = hashlib.sha256(ssl.PEM_cert_to_DER_cert(cert.read_text())).hexdigest()
        probe = Mock()
        clock = [100]
        proof = BookingProof(jobs_path, "boot", "https://127.0.0.1", digest, probe, now=lambda: clock[0])
        tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        tls.load_cert_chain(cert, private)
        server = _Server(("127.0.0.1", 0), tls, proof)
        proof.origin = "https://127.0.0.1:" + str(server.server_port)
        runner = threading.Thread(target=server.serve_forever)
        runner.start()
        self.addCleanup(server.server_close)
        self.addCleanup(runner.join, 5)
        self.addCleanup(server.shutdown)
        tls_client = ssl.create_default_context(cafile=str(cert))

        job = dict(id="booking", boot="boot", control="outside", phase="running", requesting_machine="requester",
                   requesting_key=base64.b64encode(key.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)).decode(),
                   machine="sandbox", container_id="a" * 64, until=175)
        def save_job(**changes):
            jobs_path.write_text(json.dumps({"job": {**job, **changes}}))
        save_job()
        opener = build_opener(HTTPSHandler(context=tls_client))

        def send(path, data):
            with opener.open(Request(proof.origin + "/outside/v1/" + path,
                             data=json.dumps(data).encode(), method="POST"), timeout=3) as reply:
                return json.load(reply)

        def refused(path, data):
            with self.assertRaises(HTTPError) as error:
                send(path, data)
            with error.exception as response:
                self.assertEqual(response.code, 403)
                self.assertEqual(response.headers["Server"], "Banneret")
                self.assertEqual(response.headers["Content-Type"], "application/json")
                self.assertEqual(json.load(response), {"error": "forbidden"})

        request = dict(bookingId="booking", requestingMachineId="requester", sandboxMachineId="sandbox")

        def initial(signer=key, **fields):
            value = {**request, "requestedAt": str(clock[0]), "requestNonce": secrets.token_hex(32), **fields}
            sig = signer.sign(request_signing_input(proof.origin, digest, value))
            return {**value, "signature": base64.b64encode(sig).decode("ascii")}

        for invalid in (
            request,
            initial(Ed25519PrivateKey.generate()),
            initial(requestingMachineId="colleague"),
            initial(bookingId="different-booking"),
            initial(sandboxMachineId="different"),
            initial(requestedAt="50"),
            initial(requestedAt="120"),
        ):
            refused("challenge", invalid)
        self.assertFalse(proof.pending)
        self.assertFalse(proof.seen_requests)

        issue_request = initial()
        challenge = send("challenge", issue_request)
        refused("challenge", issue_request)
        refused("challenge", initial())
        def signed(challenge, signer=key, fingerprint=digest):
            signature = signer.sign(signing_input(proof.origin, fingerprint, challenge))
            return dict(nonce=challenge["nonce"], signature=base64.b64encode(signature).decode())

        denied = signed(challenge, Ed25519PrivateKey.generate())
        refused("connect", denied)
        refused("challenge", issue_request)
        refused("connect", signed(send("challenge", initial()), fingerprint="0" * 64))
        changed = signed(send("challenge", initial()))
        save_job(container_id="b" * 64)
        refused("connect", changed)
        save_job()
        expired = signed(send("challenge", initial()))
        clock[0] += 15
        refused("connect", expired)
        probe.assert_not_called()

        valid = signed(send("challenge", initial()))
        self.assertEqual(send("connect", valid), {"bookingId": "booking", "sandboxMachineId": "sandbox"})
        probe.assert_called_once_with(job)
        refused("connect", valid)

        proof.tool = Mock(return_value={"ok": True, "output": ""})
        proof.activity = ToolActivity()
        operation = '{"kind":"list","path":"."}'
        challenge = send("challenge", initial())
        signed_tool = dict(nonce=challenge["nonce"], operation=operation,
                           signature=base64.b64encode(key.sign(
                               tool_signing_input(proof.origin, digest, challenge, operation))).decode())
        refused("connect", {**signed_tool, "operation": operation + " "})
        proof.tool.assert_not_called()
        challenge = send("challenge", initial())
        signed_tool.update(nonce=challenge["nonce"], signature=base64.b64encode(key.sign(
            tool_signing_input(proof.origin, digest, challenge, operation))).decode())
        self.assertEqual(send("connect", signed_tool)["tool"], {"ok": True, "output": ""})
        proof.tool.assert_called_once_with(job, operation)
        refused("connect", signed_tool)
        self.assertEqual(proof.activity.idle("booking", 100, 4, clock[0]), (clock[0], False))

        ended = signed(send("challenge", initial()))
        save_job(phase="ending")
        refused("connect", ended)

        # Run the attended script's actual exchange against the TLS fixture and the real list implementation.
        clock[0] = int(time.time())
        save_job(until=None)
        script = Path(__file__).with_name("outside_tool.mjs")
        workspace = dir / "empty-workspace"

        def run_list(_, operation):
            result = subprocess.run(
                ["node", "--input-type=module", "-e", script.read_text(), "--", str(workspace)],
                input=operation, text=True, capture_output=True, timeout=5, check=True)
            return json.loads(result.stdout)

        proof.tool = run_list
        proof.authorize = lambda operation: operation == ATTENDED_OPERATION
        fixture = SimpleNamespace(state={
            "key": base64.b64encode(key.private_bytes(
                serialization.Encoding.Raw, serialization.PrivateFormat.Raw, serialization.NoEncryption())).decode(),
            "machineId": "requester",
        })
        attended = runpy.run_path(str(Path(__file__).with_name("host-outside-proof")))

        def require(condition, message):
            self.assertTrue(condition, message)

        attended["exchange"](fixture, {"id": "booking", "machineId": "sandbox"},
                             {"origin": proof.origin, "certificateSha256": digest}, str(cert), require)

        # The listener asks for authorization each time, including on an already issued challenge.
        marker = dir / "proof-present"
        marker.touch()
        proof.authorize = lambda operation: marker.exists() and operation == ATTENDED_OPERATION
        challenge = send("challenge", initial())
        marker.unlink()
        signed_tool = dict(nonce=challenge["nonce"], operation=ATTENDED_OPERATION,
                           signature=base64.b64encode(key.sign(
                               tool_signing_input(proof.origin, digest, challenge, ATTENDED_OPERATION))).decode())
        refused("connect", signed_tool)

    def test_attended_record_requires_the_enrolled_host_key_and_exact_run(self):
        key = Ed25519PrivateKey.generate()
        run = "pool-host-" + "a" * 32
        body = dict(test="outside-no-seat", result="passed", host="dev", relayOrigin="https://relay.example.test",
                    hubVersion="1.2.3", runId=run, bookingId="booking", sandboxMachineId="sandbox",
                    at="2026-12-07T00:00:00Z")
        args = (key.public_key(), "dev", body["relayOrigin"], body["hubVersion"], run)
        record = sign_proof(key, body)
        self.assertTrue(verify_proof(record, *args))
        self.assertFalse(verify_proof(record, Ed25519PrivateKey.generate().public_key(), *args[1:]))
        self.assertFalse(verify_proof(record, *args[:-1], "pool-host-" + "b" * 32))
        self.assertFalse(verify_proof({**record, "payload": record["payload"].replace("booking", "other")}, *args))

    def test_active_tool_holds_idle_limit_and_completed_call_restarts_it(self):
        activity = ToolActivity()
        activity.begin("booking")
        with self.assertRaises(Refused):
            activity.begin("booking")
        self.assertEqual(activity.idle("booking", 10, 5, 20), (10, False))
        activity.finish("booking", 22)
        self.assertEqual(activity.idle("booking", 10, 5, 25), (22, False))
        self.assertEqual(activity.idle("booking", 10, 5, 27), (22, True))
        with self.assertRaises(Refused):
            activity.begin("booking")

    def test_partial_body_is_closed_on_idle_and_during_continuous_drips(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            cert, key = root / "cert.pem", root / "key.pem"
            subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
                            "-subj", "/CN=localhost", "-addext", "subjectAltName=IP:127.0.0.1",
                            "-keyout", key, "-out", cert], check=True, capture_output=True, timeout=15)
            tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            tls.load_cert_chain(cert, key)
            client = ssl.create_default_context(cafile=str(cert))
            proof = Mock()
            with _Server(("127.0.0.1", 0), tls, proof, idle_seconds=0.4, connection_seconds=1.1) as server:
                runner = threading.Thread(target=server.serve_forever)
                runner.start()
                try:
                    prefix = b"POST /outside/v1/challenge HTTP/1.1\r\nHost: localhost\r\nContent-Length: 100\r\n\r\n{"
                    with socket.create_connection(server.server_address, timeout=2) as raw:
                        with client.wrap_socket(raw, server_hostname="127.0.0.1") as conn:
                            conn.sendall(prefix)
                            conn.settimeout(0.9)
                            self.assertEqual(conn.recv(1), b"")
                    with socket.create_connection(server.server_address, timeout=2) as raw:
                        with client.wrap_socket(raw, server_hostname="127.0.0.1") as conn:
                            conn.sendall(prefix)
                            conn.settimeout(0.08)
                            stop = time.monotonic() + 2.2
                            while time.monotonic() < stop:
                                try:
                                    conn.sendall(b" ")
                                    self.assertEqual(conn.recv(1), b"")
                                    break
                                except TimeoutError:
                                    continue
                                except (BrokenPipeError, ConnectionResetError, ssl.SSLEOFError):
                                    break
                            else:
                                self.fail("A connection transmitting partial data exceeded its total deadline")
                finally:
                    server.shutdown()
                    runner.join(5)
            proof.issue.assert_not_called()


if __name__ == "__main__":
    unittest.main()
