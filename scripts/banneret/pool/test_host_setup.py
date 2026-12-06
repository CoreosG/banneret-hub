import contextlib
import hashlib
import io
import json
from pathlib import Path
import runpy
import sys
import tempfile
import unittest
from unittest.mock import patch

KIT = Path(__file__).resolve().parent
IMAGE = 'registry.example.org/pool/fixture@sha256:' + 'a' * 64


class HostSetupTests(unittest.TestCase):
    def setUp(self):
        self.setup = runpy.run_path(str(KIT / 'host-setup'))['main'].__globals__

    def cli(self, flags, ready):
        with (patch.dict(self.setup, {'report': lambda args, store: ready,
                                      'apply': self.fail}),
              patch.object(sys, 'argv', ['host-setup', '--size', '2G', '--image', IMAGE, *flags]),
              patch.dict('os.environ'), contextlib.redirect_stdout(io.StringIO()) as output):
            status = self.setup['main']()
        return status, output.getvalue()

    def test_default_dry_run_and_repeated_check_do_not_apply(self):
        code, output = self.cli([], False)
        self.assertEqual(code, 0)
        self.assertIn('Dry run', output)
        for _ in range(2):
            self.assertEqual(self.cli(['--check'], False), (1, ''))
            self.assertEqual(self.cli(['--check'], True), (0, ''))

    def test_fixture_archive_verification_uses_the_copied_bytes(self):
        data = b'fixture archive'
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / 'source'
            copy = Path(directory) / 'copy'
            source.write_bytes(data)
            self.setup['copy_archive'](source, copy, hashlib.sha256(data).hexdigest())
            self.assertEqual(copy.read_bytes(), data)
            with self.assertRaisesRegex(ValueError, 'checksum does not match'):
                self.setup['copy_archive'](source, copy.with_suffix('.bad'), '0' * 64)

    def test_existing_store_checks_digest_without_opening_podman(self):
        with (tempfile.TemporaryDirectory() as directory,
              patch.dict(self.setup, {'trusted_directory': lambda path, **kwargs: None}),
              patch.object(Path, 'lstat', autospec=True, side_effect=self.root_stat)):
            store = Path(directory) / 'store'
            check = self.setup['image_store_ready']
            self.assertFalse(check(store, IMAGE))
            index = store / 'overlay-images' / 'images.json'
            index.parent.mkdir(parents=True)
            marker = store / '.banneret-fixture'
            marker.write_text(IMAGE + '\n')
            marker.chmod(0o644)
            index.write_text(json.dumps([{'big-data-digests': {'manifest': IMAGE.rsplit('@', 1)[1]}}]))
            index.chmod(0o644)
            self.assertTrue(check(store, IMAGE))
            self.assertTrue(check(store, IMAGE))
            index.write_text('[]')
            with self.assertRaisesRegex(ValueError, 'digest is missing'):
                check(store, IMAGE)

    @staticmethod
    def root_stat(path):
        info = path.stat()
        fields = list(info)
        fields[4] = 0  # Simulate root-owned store metadata when the test runs unprivileged.
        return type(info)(fields)


if __name__ == '__main__':
    unittest.main()
