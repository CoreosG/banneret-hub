import contextlib
import io
import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

import prepare_outside_host as setup
import validate_outside_host as validation

FIXTURE = "registry.example.test/test/hub@sha256:" + "a" * 64


class OutsideHostSetup(unittest.TestCase):
    def test_setup_defaults_to_a_plan_without_host_operations(self):
        with patch.object(setup, "apply") as apply, patch.object(setup, "check") as check:
            output = io.StringIO()
            with contextlib.redirect_stdout(output):
                self.assertEqual(setup.main(["--fixture-image", FIXTURE]), 0)
            self.assertIn("Dry run", output.getvalue())
            apply.assert_not_called()
            check.assert_not_called()

    def test_check_reports_missing_prerequisites_without_applying(self):
        with patch.object(setup, "apply") as apply, patch.object(setup, "check") as check:
            check.return_value = ["Missing runsc"]
            with contextlib.redirect_stderr(io.StringIO()) as output:
                self.assertEqual(setup.main(["--check", "--fixture-image", FIXTURE]), 1)
            self.assertIn("Missing runsc", output.getvalue())
            check.assert_called_once_with(FIXTURE, "8G")
            apply.assert_not_called()

    def test_apply_requires_root_before_any_host_operation(self):
        call = Mock()
        with patch.object(setup.os, "geteuid", return_value=1000):
            with self.assertRaises(PermissionError):
                setup.apply(FIXTURE, "8G", call)
        call.assert_not_called()

    def test_image_seed_only_accepts_the_requested_digest_and_is_retryable(self):
        with tempfile.TemporaryDirectory() as directory:
            data = Path(directory)
            store = data / "images"
            marker = store / "banneret-fixture.json"
            with (
                patch.object(setup, "DATA", str(data)),
                patch.object(setup, "STORE", store),
                patch.object(setup, "SEED", marker),
                patch.object(setup, "root_directory"),
                patch.object(setup, "trusted_text", side_effect=lambda path: path.read_text()),
            ):
                call = Mock(side_effect=["", '["wrong"]', "", '["' + FIXTURE + '"]'])
                with self.assertRaisesRegex(ValueError, "requested repository digest"):
                    setup.seed_store(FIXTURE, call)
                self.assertIn('"seeded": false', marker.read_text())
                setup.seed_store(FIXTURE, call)
                self.assertIn('"seeded": true', marker.read_text())
                self.assertIn("--policy=missing", call.call_args_list[2].args)
                with self.assertRaisesRegex(ValueError, "another digest"):
                    setup.seed_store(FIXTURE.replace("a" * 64, "b" * 64), call)

    def test_validation_defaults_to_a_plan_even_with_a_cleanup_argument(self):
        with patch.object(validation, "run_fixture") as run:
            with contextlib.redirect_stdout(io.StringIO()) as output:
                self.assertEqual(validation.main(["--cleanup"]), 0)
            self.assertIn("Dry run", output.getvalue())
            run.assert_not_called()


    def test_apply_requires_dedicated_subordinate_ids_before_host_operations(self):
        with patch.object(validation.os, "geteuid") as geteuid:
            with contextlib.redirect_stderr(io.StringIO()) as output, self.assertRaises(SystemExit):
                validation.main(["--apply", "--fixture-image", FIXTURE, "--uid", "65001"])
            self.assertIn("--subids FIRST LAST", output.getvalue())
            geteuid.assert_not_called()

    def test_incomplete_container_cleanup_keeps_the_account_and_retry_manifest(self):
        with tempfile.TemporaryDirectory() as directory:
            state = Path(directory) / "fixture"
            throwaway = Mock()
            throwaway.reserve.return_value = {
                "uid": 65001, "name": "br-sbx-65001", "throwaway": {"image_store": "/fixture"},
            }
            throwaway.durable_save.side_effect = lambda path, job: path.write_text(json.dumps(job))
            podman = Mock()
            podman.command.side_effect = [
                "true", '[{"OCIRuntime":"runsc","Config":{"Env":[]}}]', "127.0.0.1:49123",
            ]
            podman.start.side_effect = lambda job: job.update(container_id="a" * 64)
            podman.clean.side_effect = RuntimeError("cleanup verification failed")
            args = SimpleNamespace(uid=65001, fixture_image=FIXTURE, quota_size="8G", cleanup=False,
                                   subids=[2000000, 2065535])
            with (
                patch.object(validation, "STATE", state),
                patch.object(validation, "root_directory"),
                patch.object(validation, "check", return_value=[]),
            ):
                with self.assertRaisesRegex(RuntimeError, "cleanup verification failed"):
                    validation.run_fixture(args, throwaway, podman)
                reserve_config = throwaway.reserve.call_args.args[1]["throwaway"]
                self.assertEqual(reserve_config["subids"], [2000000, 2065535])
                manifest = state / "uid-65001.json"
                self.assertEqual(json.loads(manifest.read_text())["account_phase"], "ready")
                throwaway.remove.assert_not_called()
                podman.clean.side_effect = None
                args.cleanup = True
                with (
                    patch.object(validation, "trusted_text", side_effect=lambda path: path.read_text()),
                    contextlib.redirect_stdout(io.StringIO()),
                ):
                    validation.run_fixture(args, throwaway, podman)
                throwaway.remove.assert_called_once()
                self.assertFalse(manifest.exists())


if __name__ == "__main__":
    unittest.main()
