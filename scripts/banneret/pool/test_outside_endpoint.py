import base64
import hashlib
import json
import ssl
import subprocess
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import Mock
from urllib.error import HTTPError
from urllib.request import build_opener, HTTPSHandler, Request

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from outside_endpoint import BookingProof, _Server, signing_input


class OutsideEndpointTest(unittest.TestCase):
    def test_running_booking_checks_owner_certificate_target_and_one_use_proof(self):
        with tempfile.TemporaryDirectory() as folder:
            self.exercise(Path(folder))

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

        job = dict(id="booking", boot="boot", control="outside", phase="running", requesting_machine="requester",
                   requesting_key=base64.b64encode(key.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)).decode(),
                   machine="sandbox", container_id="a" * 64, until=175)
        def save_job(**changes):
            jobs_path.write_text(json.dumps({"job": {**job, **changes}}))
        save_job()
        opener = build_opener(HTTPSHandler(context=ssl.create_default_context(cafile=str(cert))))

        def send(path, data):
            with opener.open(Request(proof.origin + "/outside/v1/" + path,
                             data=json.dumps(data).encode(), method="POST"), timeout=3) as reply:
                return json.load(reply)

        def refused(path, data):
            with self.assertRaises(HTTPError) as error:
                send(path, data)
            self.assertEqual(error.exception.code, 403)
            error.exception.close()

        request = dict(bookingId="booking", requestingMachineId="requester", sandboxMachineId="sandbox")
        refused("challenge", {**request, "requestingMachineId": "colleague"})
        refused("challenge", {**request, "sandboxMachineId": "different"})
        def signed(challenge, signer=key, fingerprint=digest):
            signature = signer.sign(signing_input(proof.origin, fingerprint, challenge))
            return dict(nonce=challenge["nonce"], signature=base64.b64encode(signature).decode())

        denied = signed(send("challenge", request), Ed25519PrivateKey.generate())
        refused("connect", denied)
        refused("connect", signed(send("challenge", request), fingerprint="0" * 64))
        changed = signed(send("challenge", request))
        save_job(container_id="b" * 64)
        refused("connect", changed)
        save_job()
        expired = signed(send("challenge", request))
        clock[0] += 15
        refused("connect", expired)
        probe.assert_not_called()

        valid = signed(send("challenge", request))
        self.assertEqual(send("connect", valid), {"bookingId": "booking", "sandboxMachineId": "sandbox"})
        probe.assert_called_once_with(job)
        refused("connect", valid)
        ended = signed(send("challenge", request))
        save_job(phase="ending")
        refused("connect", ended)


if __name__ == "__main__":
    unittest.main()
