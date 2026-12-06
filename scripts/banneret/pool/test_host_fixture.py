import contextlib
import io
import runpy
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from host_fixture import FixtureBookings, POOL


class HostFixtureTests(unittest.TestCase):
    def setUp(self):
        self.fixture = FixtureBookings('http://127.0.0.1:6789', 'fixture-host', 'small', 'sha256:unused', 'inside')

    def test_created_booking_has_per_run_tag(self):
        with (patch.object(self.fixture, 'call', return_value={'id': 'mine', 'taskId': self.fixture.run_id}) as call,
              contextlib.redirect_stdout(io.StringIO())):
            self.assertEqual(self.fixture.create(), 'mine')
        method, target, request = call.call_args.args
        self.assertEqual((method, target), ('POST', POOL + '/sandboxes'))
        self.assertEqual(request['taskId'], self.fixture.run_id)
        self.assertEqual(self.fixture.created, {'mine'})

    def test_cleanup_retries_each_tagged_booking_and_ignores_other_bookings(self):
        self.fixture.created = {'first', 'second'}
        self.fixture.attempted = True
        cancelled = []
        checked = []

        def call(method, target, body=None):
            if target == POOL:
                return {'bookings': [{'id': booking, 'hostId': self.fixture.host}
                                     for booking in ('first', 'second', 'lost-reply', 'unrelated')]}
            booking = target.rsplit('/', 1)[-1]
            if method == 'DELETE':
                cancelled.append(booking)
                if booking == 'first':
                    raise RuntimeError('Fixture relay rejected cancellation')
            return {'id': booking, 'state': 'running',
                    'taskId': 'other-run' if booking == 'unrelated' else self.fixture.run_id}

        def wait(booking):
            checked.append(booking)
            if booking == 'first':
                raise RuntimeError('Fixture account remains')

        with patch.object(self.fixture, 'call', side_effect=call):
            unresolved = self.fixture.cleanup(wait)
            with self.assertRaisesRegex(RuntimeError, 'different run'):
                self.fixture.cancel('unrelated')
        self.assertEqual(cancelled, ['first', 'lost-reply', 'second'])
        self.assertEqual(checked, cancelled)
        self.assertEqual(unresolved, ['Check or cancel booking first.', 'Verify host cleanup for booking first.'])

    def test_integration_stops_before_enrolment_on_failed_setup(self):
        integration = Path(__file__).with_name('host-integration')
        main = runpy.run_path(str(integration))['main']
        with (patch.object(sys, 'argv', [str(integration), '--run', '--case', 'cancel', '--host', 'fixture-host',
                   '--origin', 'https://fixture.invalid', '--size', '1G', '--sandbox-size', 'small',
                   '--image', 'fixture.invalid/pool/hub@sha256:' + '0' * 64, '--hub-version', '0.1.1']),
              patch.dict('os.environ', {'CI': '', 'GITHUB_ACTIONS': ''}),
              patch('sys.stdin.isatty', return_value=True), patch('os.geteuid', return_value=1000),
              patch('subprocess.run', return_value=SimpleNamespace(returncode=1)) as run,
              patch.object(FixtureBookings, 'enrol', side_effect=AssertionError('unexpected enrolment'))):
            with self.assertRaisesRegex(RuntimeError, 'Host setup check must pass'):
                main()
        self.assertIn('--check', run.call_args.args[0])


if __name__ == '__main__':
    unittest.main()
