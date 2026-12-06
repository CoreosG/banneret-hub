"""Own the tagged bookings from one attended fixture run."""

import base64
import re
import time
import uuid
from urllib.parse import quote

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from relay import signed_request

POOL = '/relay/v1/pool'
ID = re.compile(r'[A-Za-z0-9._-]{1,128}')
REQUEST_ERROR = (OSError, RuntimeError, ValueError, KeyError, TypeError, AttributeError)


class FixtureBookings:
    def __init__(self, origin, host, size, digest, control):
        key = Ed25519PrivateKey.generate()
        self.state = {'origin': origin, 'key': base64.b64encode(key.private_bytes(
            serialization.Encoding.Raw, serialization.PrivateFormat.Raw, serialization.NoEncryption())).decode()}
        self.public = base64.b64encode(key.public_key().public_bytes(
            serialization.Encoding.Raw, serialization.PublicFormat.Raw)).decode()
        self.run_id = 'pool-host-' + uuid.uuid4().hex
        self.host = host
        self.size = size
        self.digest = digest
        self.control = control
        self.created = set()
        self.attempted = False

    def call(self, method, target, body=None, *, enrolled=True):
        return signed_request(self.state, method, target, body, enrolled=enrolled, direct=True)

    def enrol(self, version):
        start = self.call('POST', '/relay/v1/enroll/start', {
            'publicKey': self.public,
            'machine': {'environmentId': self.run_id, 'label': 'Pool host integration', 'kind': 'server',
                        'hostname': 'pool-fixture', 'os': 'Linux', 'hubVersion': version,
                        'policyFingerprint': None, 'sandbox': {'enabled': False, 'image': None}},
        }, enrolled=False)
        with open('/dev/tty', 'w') as terminal:
            print('Confirm this enrolment as the fixture booking owner.', file=terminal)
            print(start['browserUrl'], start['confirmCode'], file=terminal, flush=True)
        deadline = time.monotonic() + 180
        while time.monotonic() < deadline:
            reply = self.call('POST', '/relay/v1/enroll/poll', {'pairingId': start['pairingId']}, enrolled=False)
            if reply['state'] == 'approved':
                self.state.update(machineId=reply['machineId'], token=reply['token'])
                return
            if reply['state'] not in ('pending', 'awaiting_approval'):
                raise RuntimeError('Fixture enrolment was refused or expired')
            time.sleep(min(5, max(0.1, reply.get('retryAfterMs', 1000) / 1000)))
        raise RuntimeError('Timed out waiting for fixture enrolment')

    def create(self):
        self.attempted = True
        result = self.call('POST', POOL + '/sandboxes', {'hostId': self.host, 'size': self.size,
                           'image': self.digest, 'control': self.control, 'taskId': self.run_id})
        booking = result['id']
        if not ID.fullmatch(booking) or result.get('taskId') != self.run_id:
            raise RuntimeError('Relay did not return this run’s tagged booking')
        self.created.add(booking)
        print(f'Created fixture booking {booking}. Pair and enrol its sandbox when it starts.', flush=True)
        return booking

    def read(self, booking):
        if not ID.fullmatch(booking):
            raise ValueError('Invalid fixture booking ID')
        result = self.call('GET', POOL + '/sandboxes/' + quote(booking, safe=''))
        if result.get('id') != booking:
            raise RuntimeError('Relay returned a different booking')
        return result

    def owned(self, booking):
        result = self.read(booking)
        if result.get('taskId') != self.run_id:
            raise RuntimeError('Refused a booking from a different run')
        return result

    def cancel(self, booking):
        result = self.owned(booking)
        if result['state'] not in ('ended', 'ending', 'cleanup_failed'):
            self.call('DELETE', POOL + '/sandboxes/' + quote(booking, safe=''))

    def cleanup(self, wait):
        if not self.attempted:
            return []
        unresolved = []
        bookings = set(self.created)
        try:
            # Recover a tagged booking if its create request succeeded without a response.
            candidates = self.call('GET', POOL)['bookings']
            for candidate in candidates:
                if candidate['hostId'] != self.host or candidate['id'] in bookings:
                    continue
                if self.read(candidate['id']).get('taskId') == self.run_id:
                    bookings.add(candidate['id'])
        except REQUEST_ERROR:
            unresolved.append(f'Look for any unacknowledged booking with tag {self.run_id}.')
        for booking in sorted(bookings):
            try:
                self.cancel(booking)
            except REQUEST_ERROR:
                unresolved.append(f'Check or cancel booking {booking}.')
        for booking in sorted(bookings):
            try:
                wait(booking)
            except REQUEST_ERROR:
                unresolved.append(f'Verify host cleanup for booking {booking}.')
        return unresolved
