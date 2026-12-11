import base64
import io
import json
import os
import stat
import tempfile
import unittest
from contextlib import nullcontext
from pathlib import Path
from types import SimpleNamespace
from urllib.error import HTTPError, URLError
from unittest.mock import Mock, patch

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from relay import receive_machine_policy
from sandbox import SIGN_IN_FILE_LIMIT, Bookings, Podman, copy_sign_ins, pin_mount
from sandbox_network import bridge_name, rules


class SandboxTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.runtime = Mock()
        self.runtime.machine.return_value = "sandbox-machine"
        self.report = Mock(return_value={"endsAt": "2030-01-01T01:00:00Z"})
        self.digest = "sha256:" + "a"*64
        self.policy = {"limits":{"id":"dev", "sandbox_slots":{"gpu":1}}, "sizes":{"gpu":{"cpu":1,"disk":"1G","memory":"1G"}}}
        cfg = dict(origin="https://relay.example", **self.policy, runner=dict(time_limit="1h", idle_limit="5m",
                                                                            images={self.digest:"example/image"}))
        # Sign-in sources may not be reached through a symlink, and the macOS temporary folder is.
        self.jobs = Bookings(Path(directory.name).resolve(), cfg, self.runtime, self.report, "boot", now=lambda:1)
        key = self.key = Ed25519PrivateKey.generate()
        self.sign_offer()
        self.seats = [dict(person="p1", name="user-a", uid=1234)]

    def sign_offer(self, **fields):
        body = json.dumps(dict(hostId="dev", size="gpu", image=self.digest, **fields)).encode()
        key = self.key
        header = b"relay/v1\nPOST\n/relay/v1/pool/sandboxes\nm1\n1\ntime\n"
        b64 = lambda data: base64.b64encode(data).decode()
        self.offer = dict(id="sandbox", offerId="first", machineId="m1", personId="p1", deadline="2030-01-01T00:00:00Z",
                          counter="1", sentAt="time", bodyBase64=b64(body), signature=b64(key.sign(header+body)),
                          publicKey=b64(key.public_key().public_bytes(serialization.Encoding.Raw,serialization.PublicFormat.Raw)))

    def accept(self):
        self.jobs.accept(self.offer, "gpu", self.policy, self.seats)
        return next(iter(self.jobs.jobs))

    def test_signed_machine_policy_pins_the_images_a_host_starts(self):
        admin = Ed25519PrivateKey.generate()
        b64 = lambda data: base64.b64encode(data).decode()
        public = admin.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
        state = dict(origin="https://relay.example", machinePolicyPublicKey=b64(public))

        def serve(held, revision, image, key=admin):
            data = json.dumps(dict(schemaVersion=1, revision=revision, sandboxImages=[image])).encode()
            signature = key.sign(b"relay/v1/machine-policy\nhttps://relay.example\n" + data)
            return receive_machine_policy(held, state, dict(document=b64(data), signature=b64(signature)))

        pinned = serve({}, 1, "sha256:" + "b"*64)
        self.jobs.machine_policy = pinned
        self.jobs.accept(self.offer, "gpu", self.policy, self.seats)
        self.assertFalse(self.jobs.jobs)

        forged = serve(pinned, 2, self.digest, Ed25519PrivateKey.generate())
        self.assertEqual(forged, {**pinned, "refused": True})
        self.jobs.machine_policy = forged
        self.jobs.accept(self.offer, "gpu", self.policy, self.seats)
        self.assertFalse(self.jobs.jobs)

        self.jobs.machine_policy = serve(forged, 3, self.digest)
        self.accept()

    def test_machine_policy_follows_an_admin_key_rotation(self):
        b64 = lambda data: base64.b64encode(data).decode()
        raw = lambda key: b64(key.public_key().public_bytes(serialization.Encoding.Raw,
                                                           serialization.PublicFormat.Raw))
        admin, following = Ed25519PrivateKey.generate(), Ed25519PrivateKey.generate()
        origin = "https://relay.example"
        state = dict(origin=origin, machinePolicyPublicKey=raw(admin))
        rotation = f"{raw(following)} " + b64(admin.sign(
            f"relay/v1/machine-policy/key-rotation\n{origin}\n{raw(admin)}\n{raw(following)}\n".encode()))

        def serve(held, revision, key, record=None, **fields):
            data = json.dumps(dict(schemaVersion=1, revision=revision, **fields)).encode()
            reply = dict(document=b64(data), signature=b64(key.sign(
                f"relay/v1/machine-policy\n{origin}\n".encode() + data)))
            return receive_machine_policy(held, state, reply | ({"keyRotation": record} if record else {}))

        first = serve({}, 1, admin, rotation)
        self.assertNotIn("publicKey", first)
        self.assertEqual(serve(first, 2, following), {**first, "refused": True})
        rotated = serve(first, 2, following, rotation)
        self.assertEqual(rotated["publicKey"], raw(following))
        self.assertEqual(serve(rotated, 3, following)["revision"], 3)
        # The overlap is over for this host.
        self.assertEqual(serve(rotated, 3, admin), {**rotated, "refused": True})

        limits = {"providers": {"allowedDrivers": ["codex"]}, "worktreeLayoutCommands": False}
        self.assertNotIn("refused", serve(rotated, 3, following, limits=limits))
        for unknown in ({"maxRuntimeMode": "auto"}, {"providers": {}}):
            self.assertTrue(serve(rotated, 3, following, limits=unknown)["refused"])

    def test_only_an_inside_booking_that_asks_starts_with_the_duty_loop(self):
        self.policy["control"] = ["inside", "outside"]
        for fields, on in (({}, False), ({"dutyRuns": False}, False), ({"dutyRuns": "yes"}, False),
                           ({"dutyRuns": True, "control": "outside"}, False), ({"dutyRuns": True}, True)):
            with self.subTest(fields=fields):
                self.jobs.jobs.clear()
                self.sign_offer(**fields)
                job = self.jobs.jobs[self.accept()]
                podman = Podman()
                with (patch.object(podman, "clean_mounts"), patch.object(podman, "command") as command,
                      patch.object(podman, "verify")):
                    podman.create(job)
                self.assertEqual("BANNERET_PERSONA_DUTY_LOOP=1" in command.call_args_list[0].args, on)

    def test_verify_before_start(self):
        self.offer["counter"]="2"
        with self.assertRaises(InvalidSignature):
            self.accept()
        self.assertFalse(self.jobs.jobs)
        self.runtime.start.assert_not_called()

    def test_outside_uses_signed_choice_and_never_reports_sign_ins(self):
        self.sign_offer(control="outside")
        self.policy["control"] = ["outside"]
        self.jobs.sign_ins = {"codex": ".codex"}
        key = self.accept()
        self.jobs.step(key, [], ["missing_sign_ins"])
        job = self.jobs.jobs[key]
        self.assertEqual(job["control"], "outside")
        self.assertNotIn("sign_ins", job)
        self.assertNotIn("missingSignIns", self.report.call_args.args[1])
        podman = Podman()
        with (patch.object(podman, "clean_mounts"),
              patch.object(podman, "command") as command,
              patch.object(podman, "verify")):
            podman.create(job)
        args = command.call_args_list[0].args
        self.assertIn("BANNERET_SANDBOX_CONTROL=outside", args)
        self.assertIn("BANNERET_SANDBOX_IMAGE=" + job["image"], args)  # a company host's sandbox too
        self.assertIn("--http-proxy=false", args)
        self.assertNotIn("--volume", args)

    def test_local_control_ceiling_rejects_signed_outside_before_start(self):
        self.sign_offer(control="outside")
        self.policy["control"] = ["outside"]
        self.jobs.config["runner"]["control"] = ["inside"]
        self.jobs.step(self.accept(), [])
        self.runtime.start.assert_not_called()
        self.assertEqual(self.report.call_args.args[1]["reason"], "not_offered")

    def test_throwaway_cleanup_retries_after_container_removal_without_reusing_uid(self):
        self.sign_offer(control="outside")
        self.policy["control"] = ["outside"]
        self.policy["limits"]["noSeatBookings"] = "on"
        self.jobs.config["runner"].update(noSeatBookings="on", throwaway={
            "uids": [61001, 61002], "subids": [300000, 499999],
            "tasks": {"gpu": 50}, "image_store": "/approved/images",
        })
        self.seats = []
        def missing(_identity):
            raise KeyError()
        with (patch("throwaway.pwd.getpwuid", side_effect=missing),
              patch("throwaway.pwd.getpwnam", side_effect=missing),
              patch("throwaway.grp.getgrgid", side_effect=missing),
              patch("throwaway.grp.getgrnam", side_effect=missing),
              patch("throwaway.HOMES", str(self.jobs.path.parent)),
              patch("throwaway.subid_rows", return_value=[]),
              patch("throwaway.pwd.getpwall", return_value=[]),
              patch("throwaway.grp.getgrall", return_value=[]),
              patch("throwaway.provision") as provision,
              patch("throwaway.start_manager"),
              patch("throwaway.remove", side_effect=[RuntimeError("busy"), None]) as remove):
            key = self.accept()
            self.jobs.step(key, [])
            self.assertEqual(self.jobs.jobs[key]["uid"], 61001)
            self.assertEqual(self.jobs.jobs[key]["account_phase"], "ready")
            self.assertEqual(self.jobs.jobs[key]["throwaway"]["subid"], 300000)
            provision.assert_called_once()
            self.jobs.step(key, [dict(sandboxId="sandbox", offerId="first", action="cancel")])
            self.assertEqual(self.jobs.jobs[key]["phase"], "quarantined")
            self.assertEqual(self.jobs.jobs[key]["account_phase"], "removing")
            self.assertEqual(self.report.call_args.args[1]["state"], "cleanup_failed")
            self.jobs.retry_cleanup("sandbox", "first")
            self.assertEqual(remove.call_count, 2)
            self.runtime.clean.assert_called_once()
            self.assertFalse(self.jobs.jobs)
            self.offer["offerId"] = "second"
            second = self.jobs.jobs[self.accept()]
            self.assertEqual(second["uid"], 61002)
            self.assertEqual(second["throwaway"]["subid"], 365536)

    def test_throwaway_requires_outside_and_both_switches(self):
        self.seats = []
        self.sign_offer(control="outside")
        self.policy["control"] = ["inside", "outside"]
        self.policy["limits"]["noSeatBookings"] = "on"
        with patch("throwaway.reserve") as reserve:
            self.jobs.step(self.accept(), [])
            reserve.assert_not_called()
            self.assertEqual(self.report.call_args.args[1]["reason"], "member_account_missing")
            self.sign_offer(control="inside")
            self.jobs.config["runner"]["noSeatBookings"] = "on"
            self.jobs.step(self.accept(), [])
            reserve.assert_not_called()
            self.assertEqual(self.report.call_args.args[1]["reason"], "member_account_missing")

    def test_cancel_extend_and_verified_cleanup(self):
        key=self.accept()
        self.jobs.step(key, [])
        self.assertEqual(self.jobs.jobs[key]["phase"],"running")
        target=dict(sandboxId="sandbox", offerId="first")
        self.jobs.step(key,[dict(target,action="extend",endsAt="2030-01-01T02:00:00Z")])
        self.assertEqual(self.report.call_args.args[1]["endsAt"],"2030-01-01T02:00:00Z")
        self.jobs.step(key,[dict(target,action="cancel")])
        self.assertFalse(self.jobs.jobs)
        self.runtime.clean.assert_called_once()
        self.assertEqual([call.args[1]["state"] for call in self.report.call_args_list],
                         ["starting","running","running","ending","ended"])

    def test_queue_policy_caps_run_and_acknowledges_capped_extension(self):
        self.policy["queuePolicy"] = {"time_limit": "2h", "idle_limit": "2m"}
        key = self.accept()
        self.jobs.step(key, [])
        job = self.jobs.jobs[key]
        self.assertEqual(job["until"], 3601)
        self.assertEqual(job["idle_limit"], 120)
        self.jobs.step(key, [dict(sandboxId="sandbox", offerId="first", action="extend",
                                  endsAt="2030-01-01T02:00:00Z")])
        self.assertEqual(self.report.call_args.args[1]["endsAt"], "1970-01-01T01:00:01.000Z")
        self.assertEqual(job["until"], 3601)

    def test_failed_extension_acknowledgements_cannot_keep_expired_job_running(self):
        self.policy["queuePolicy"] = {"time_limit": "2h"}
        key = self.accept()
        self.jobs.step(key, [])
        directive = dict(sandboxId="sandbox", offerId="first", action="extend",
                         endsAt="2030-01-01T02:00:00Z")
        self.report.side_effect = URLError("state route unavailable")
        poll_facts = Mock(return_value={"directives": [directive]})
        for now in (3590, 3601, 3631):
            self.jobs.now = lambda: now
            try:
                self.jobs.step(key, poll_facts()["directives"])
            except URLError:
                pass
            if now < 3601:
                self.runtime.clean.assert_not_called()
        self.runtime.clean.assert_called_once()
        self.assertEqual(poll_facts.call_count, 3)
        self.assertEqual(self.jobs.jobs[key]["phase"], "report_cleanup")
        self.assertEqual(self.jobs.jobs[key]["reason"], "expired")
        states = [call.args[1]["state"] for call in self.report.call_args_list]
        self.assertEqual(states, ["starting", "running", "running", "ending", "ending"])

    def test_podman_enforces_the_host_deadline_without_relay_access(self):
        podman = Podman()
        job = dict(id="sandbox", name="booking", image="example/image",
                   limits={"cpu": 1, "memory": "1G", "disk": "1G"}, host_until=151)
        with (patch.object(podman, "containers", return_value=[]),
              patch.object(podman, "command") as command,
              patch.object(podman, "verify"),
              patch("sandbox.time.time", return_value=100)):
            podman.start(job)
        args = command.call_args_list[0].args
        self.assertEqual(args[args.index("--timeout") + 1], "51")

    def test_queue_policy_can_leave_run_and_idle_unbounded(self):
        self.policy["queuePolicy"] = {"time_limit": "none"}
        del self.jobs.config["runner"]["time_limit"]
        del self.jobs.config["runner"]["idle_limit"]
        self.report.return_value = {"endsAt": None}
        key = self.accept()
        self.jobs.step(key, [])
        self.runtime.has_work.return_value = False
        self.jobs.now = lambda: 86_400
        self.jobs.step(key, [])
        self.assertEqual(self.jobs.jobs[key]["phase"], "running")
        self.assertIsNone(self.jobs.jobs[key]["until"])

    def test_reboot_and_cleanup_failure_hold_slot(self):
        key=self.accept()
        self.jobs.step(key,[])
        self.jobs.boot="next-boot"
        self.runtime.clean.side_effect=RuntimeError()
        self.jobs.step(key,[])
        self.assertEqual(self.report.call_args.args[1]["reason"],"host_restarted")
        self.assertEqual(self.report.call_args.args[1]["state"],"cleanup_failed")
        facts={"contention":{"freeSlots":{}}}
        self.jobs.config["sizes"]["large"] = self.policy["sizes"]["gpu"]
        self.jobs.facts(facts,{"gpu":1,"large":1})
        self.assertEqual(facts["contention"]["freeSlots"],{"gpu":0,"large":1})
        self.runtime.clean.side_effect=None
        self.jobs.retry_cleanup("sandbox","first")
        self.assertFalse(self.jobs.jobs)
        self.assertEqual(self.report.call_args.args[1]["state"],"ended")

    def test_missing_account_does_not_block_the_line(self):
        self.seats=[]
        self.jobs.step(self.accept(),[])
        self.assertFalse(self.jobs.jobs)
        self.runtime.start.assert_not_called()
        self.runtime.clean.assert_not_called()
        self.assertEqual(self.report.call_args.args[1]["reason"],"member_account_missing")

    def test_zero_cpu_reports_no_slots_and_cannot_start(self):
        zero = dict(self.policy["sizes"]["gpu"], cpu=0)
        disabled_policy = dict(self.policy, sizes={"gpu": zero})
        self.jobs.accept(self.offer, "gpu", disabled_policy, self.seats)
        self.assertFalse(self.jobs.jobs)
        self.jobs.config["sizes"] = {"gpu": zero}
        self.jobs.accept(self.offer, "gpu", self.policy, self.seats)
        self.assertFalse(self.jobs.jobs)
        facts = {"contention": {"freeSlots": {}}}
        self.jobs.facts(facts, {"gpu": 1})
        self.assertEqual(facts["contention"]["freeSlots"], {"gpu": 0})

    def test_read_only_sign_ins_from_only_the_booking_person_home(self):
        podman = Podman()
        owner = self.jobs.path.parent / "user-a"
        owner.mkdir()
        (owner / ".claude").mkdir()
        other = self.jobs.path.parent / "user-b"
        other.mkdir()
        (owner / ".cursor").symlink_to(other, target_is_directory=True)
        account = SimpleNamespace(pw_dir=str(owner), pw_uid=os.getuid())
        job = dict(id="sandbox", name="booking", image="example/image",
                   limits={"cpu": 1, "memory": "1G", "disk": "1G"},
                   sign_ins={"claudeAgent": ".claude", "codex": ".codex", "cursor": ".cursor"})
        directory = self.jobs.path.parent / "pinned"
        claude = owner / ".claude"
        before = claude.stat()
        def bind(fd, target):
            claude.rename(owner / ".old")
            claude.symlink_to(other, target_is_directory=True)
            after = os.fstat(fd)
            self.assertEqual((after.st_dev, after.st_ino), (before.st_dev, before.st_ino))
            self.assertEqual(target, directory / "claudeAgent")
        with (patch.object(podman, "containers", return_value=[]),
              patch.object(podman, "command") as command,
              patch.object(podman, "verify"),
              patch("sandbox.mount_directory", return_value=directory),
              patch("sandbox.open_mount_directory", return_value=directory),
              patch("sandbox.pin_mount", side_effect=bind),
              patch("sandbox.booking_account", return_value=account)):
            self.assertEqual(podman.start(job), ["codex", "cursor"])
        args = command.call_args_list[0].args
        self.assertEqual(args.count("--volume"), 1)
        self.assertIn(f"{directory}/claudeAgent:/run/banneret-sign-ins/claudeAgent:ro,nosuid,nodev,noexec", args)
        self.assertIn("CLAUDE_CONFIG_DIR=/run/banneret-sign-ins/claudeAgent", args)

    def test_fd_bind_uses_the_open_object_and_rejects_an_inode_mismatch(self):
        owner = self.jobs.path.parent / "owner"
        owner.mkdir()
        target = self.jobs.path.parent / "target"
        fd = os.open(owner, os.O_DIRECTORY)
        self.addCleanup(os.close, fd)
        with patch("sandbox.subprocess.run") as run:
            with self.assertRaisesRegex(RuntimeError, "sign-in mount changed"):
                pin_mount(fd, target)
        self.assertIn(f"/proc/self/fd/{fd}", run.call_args.args[0])
        self.assertEqual(run.call_args.kwargs["pass_fds"], (fd,))

    def test_new_container_is_removed_without_launch_on_verification_failure(self):
        podman = Podman()
        container = "a" * 64
        job = dict(id="sandbox", name="booking", image="example/image@sha256:" + "a" * 64,
                   limits={"cpu": 1, "memory": "1G", "disk": "1G"})
        with (patch.object(podman, "containers", side_effect=[[], [container]]),
              patch.object(podman, "command", side_effect=[container, '[{}]']) as command,
              patch.object(podman, "clean") as clean):
            with self.assertRaises(RuntimeError):
                podman.start(job)
        self.assertEqual([call.args[1] for call in command.call_args_list], ["create", "container"])
        clean.assert_called_once_with(job)

    def test_recovered_container_cannot_use_an_unrelated_readonly_source(self):
        podman = Podman()
        owner = self.jobs.path.parent / "user-a"
        owner.mkdir()
        (owner / ".claude").mkdir()
        container = "a" * 64
        job = dict(id="sandbox", name="booking", image="example/image@sha256:" + "a" * 64,
                   sign_ins={"claudeAgent": ".claude"}, container_id=container,
                   mount_inodes={"claudeAgent": [1, 2]})
        inspection = json.dumps([{
            "Id": container, "Name": job["name"], "ImageDigest": "sha256:" + "a" * 64,
            "Config": {"Labels": {"banneret.sandbox": job["id"], "banneret.booking": job["name"]}},
            "State": {"Running": True},
            "Mounts": [{"Source": str(owner), "Destination": "/run/banneret-sign-ins/claudeAgent",
                        "Type": "bind", "RW": False}],
        }])
        with (patch.object(podman, "containers", return_value=[container]),
              patch.object(podman, "command", return_value=inspection),
              patch.object(podman, "clean") as clean,
              patch("sandbox.booking_account", return_value=SimpleNamespace(pw_dir=str(owner), pw_uid=os.getuid()))):
            with self.assertRaises(RuntimeError):
                podman.start(job)
        clean.assert_called_once_with(job)

    def test_mapped_sign_in_account_cannot_be_shared_with_a_seat(self):
        self.jobs.sign_ins = {"codex": ".codex"}
        self.jobs.config["runner"]["accounts"] = {"p1": "alias"}
        self.seats = [dict(person="p2", name="user-a", uid=1234)]
        accounts = {
            "alias": SimpleNamespace(pw_name="alias", pw_uid=1234),
            "user-a": SimpleNamespace(pw_name="user-a", pw_uid=1234),
        }
        with patch("sandbox.pwd.getpwnam", side_effect=accounts.__getitem__):
            self.jobs.step(self.accept(), [], ["missing_sign_ins"])
        self.runtime.start.assert_not_called()
        self.assertEqual(self.report.call_args.args[1]["reason"], "member_account_missing")

    def test_a_removed_seat_home_is_never_mapped_to_someone_else(self):
        self.jobs.sign_ins = {"codex": ".codex"}
        self.jobs.config["runner"]["accounts"] = {"p1": "former"}
        removed = dict(person="p2", name="former", uid=1234, removed=True)
        former = SimpleNamespace(pw_name="former", pw_uid=1234)
        with patch("sandbox.pwd.getpwnam", return_value=former):
            self.jobs.accept(self.offer, "gpu", self.policy, [], [removed])
        job, = self.jobs.jobs.values()
        self.assertEqual(job["reason"], "member_account_missing")
        self.assertNotIn("sign_ins", job)

    def test_booking_ends_and_drops_sign_ins_when_its_account_gains_another_person(self):
        self.jobs.sign_ins = {"codex": ".codex"}
        self.runtime.start.return_value = []
        key = self.accept()
        self.jobs.step(key, [])
        self.jobs.end_accounts(set(), self.seats)
        self.assertEqual(self.jobs.jobs[key]["phase"], "running")
        self.jobs.config["runner"]["accounts"] = {"p2": "alias"}
        with patch("sandbox.pwd.getpwnam", return_value=SimpleNamespace(pw_name="alias", pw_uid=1234)):
            self.jobs.end_accounts(set(), self.seats)
        self.jobs.step(key, [])
        self.runtime.clean.assert_called_once()
        self.assertNotIn(key, self.jobs.jobs)

    def test_missing_sign_ins_follow_the_host_flag_and_survive_startup(self):
        self.jobs.sign_ins = {"claudeAgent": ".claude"}
        self.runtime.start.return_value = ["claudeAgent"]
        self.runtime.machine.side_effect = [None, "sandbox-machine"]
        key = self.accept()
        self.jobs.step(key, [])
        self.assertEqual(self.report.call_args.args[1]["state"], "starting")
        self.assertNotIn("missingSignIns", self.report.call_args.args[1])
        self.jobs.step(key, [], ["missing_sign_ins"])
        self.assertEqual(self.runtime.start.call_count, 2)
        state = self.report.call_args.args[1]
        self.assertEqual(state["state"], "running")
        self.assertEqual(state["missingSignIns"], ["claudeAgent"])

    def test_restart_removes_invalid_running_container_before_reporting_host_facts(self):
        key = self.accept()
        self.jobs.step(key, [])
        self.runtime.verify.side_effect = RuntimeError("Sandbox sign-in mount changed")
        restarted = Bookings(self.jobs.path.parent, self.jobs.config, self.runtime,
                             self.report, "boot", now=lambda: 1)
        self.runtime.clean.assert_called_once()
        facts = {"contention": {"freeSlots": {}}}
        restarted.facts(facts, {"gpu": 1})
        self.assertEqual(facts["running"], [])
        self.assertEqual(restarted.jobs[key]["phase"], "report_cleanup")

    def test_personal_booking_uses_only_the_enrolled_owner_account(self):
        self.jobs.personal_owner = "p2"
        self.jobs.accept(self.offer, "gpu", self.policy, self.seats)
        self.assertFalse(self.jobs.jobs)
        self.jobs.personal_owner = "p1"
        with (patch("sandbox.os.getuid", return_value=3301),
              patch("sandbox.os.geteuid", return_value=3301),
              patch("sandbox.pwd.getpwuid", return_value=SimpleNamespace(pw_name="local", pw_uid=3301))):
            self.jobs.accept(self.offer, "gpu", self.policy, self.seats)
        job = next(iter(self.jobs.jobs.values()))
        self.assertEqual((job["personal"], job["login"], job["uid"]), ("dev", "local", 3301))
        self.runtime.verify.side_effect = RuntimeError("Personal sandbox sign-in source changed")
        self.jobs.step(next(iter(self.jobs.jobs)), [])
        self.runtime.clean.assert_called_once()
        self.assertEqual(self.report.call_args.args[1]["reason"], "runtime_failed")

    def test_personal_network_rules_block_host_routes_and_tailnet_with_an_owner_exception(self):
        bridge = bridge_name("booking")
        policy = rules(bridge, ["203.0.113.0/24", "fd7a:115c:a1e0::/48"], ["192.168.10.5/32"])
        self.assertIn("100.64.0.0/10", policy)
        self.assertIn("203.0.113.0/24", policy)
        self.assertIn("fd7a:115c:a1e0::/48", policy)
        self.assertIn("ip6 daddr != 2000::/3 drop", policy)
        self.assertLess(policy.index("192.168.10.5"), policy.index("192.168.0.0/16"))
        self.assertEqual(policy.count(f'iifname "{bridge}"'), 7)

    def test_personal_container_requires_auto_namespace_and_verified_firewall(self):
        podman = Podman()
        home = self.jobs.path.parent / "owner"
        graph = home / "storage"
        graph.mkdir(parents=True)
        job = dict(id="sandbox", name="banneret-" + "a" * 64, image="example/image@" + self.digest,
                   personal="personal-test", network_allow=[],
                   limits={"cpu": 1, "memory": "1G", "disk": "1G"},
                   sign_ins={"claudeAgent": ".claude"})
        info = {"store": {"graphRoot": str(graph)}, "host": {"security": {"rootless": True}}}
        with (patch("sandbox.booking_account", return_value=SimpleNamespace(pw_dir=str(home), pw_uid=os.getuid())),
              patch.object(podman, "personal_environment", return_value={}),
              patch.object(podman, "personal_command", return_value=json.dumps(info)),
              patch.object(podman, "clean_mounts"),
              patch.object(podman, "clean_personal_network"),
              patch.object(podman, "mount_source", return_value=home / "locked"),
              patch("sandbox.open_sign_in_copy_directory"),
              patch("sandbox.copy_sign_ins", return_value=({"claudeAgent": (1, 2, 3, 4)}, [])),
              patch.object(podman, "command", return_value="b" * 64) as command,
              patch.object(podman, "verify"),
              patch.object(podman, "verify_personal_network", side_effect=RuntimeError("Firewall missing")),
              patch("sandbox_network.host_routes", return_value=[]),
              patch("sandbox_network.protected_network", return_value=nullcontext("c" * 64))):
            with self.assertRaisesRegex(RuntimeError, "Firewall missing"):
                podman.create(job)
        calls = [call.args for call in command.call_args_list]
        create = next(args for args in calls if args[1] == "create")
        self.assertIn("--userns=auto", create)
        self.assertIn("--no-hosts", create)
        self.assertIn(f"{home}/locked:/run/banneret-sign-ins/claudeAgent:ro,nosuid,nodev,noexec", create)
        self.assertIn("BANNERET_SANDBOX_IMAGE=" + job["image"], create)
        self.assertEqual(create[create.index("--network") + 1], job["name"])
        self.assertNotIn("start", [args[1] for args in calls])

    def test_personal_sandbox_reads_a_read_only_copy_of_only_the_sign_in_file(self):
        base = self.jobs.path.parent
        home, copies = base / "owner-home", base / "runtime" / "banneret-pool-mounts"
        copies.parent.mkdir()
        (home / "storage").mkdir(parents=True)
        (home / ".claude").mkdir()
        (home / ".claude" / ".credentials.json").write_text("fake-claude-sign-in")
        (home / ".claude" / "history.jsonl").write_text("fake history")
        # A sign-in file that points elsewhere is skipped, and so is a missing folder.
        (home / ".codex").mkdir()
        (base / "elsewhere.json").write_text("fake")
        (home / ".codex" / "auth.json").symlink_to(base / "elsewhere.json")
        name, container = "banneret-" + "a" * 64, "b" * 64
        job = dict(id="sandbox", name=name, image="example/image@" + self.digest, uid=os.getuid(),
                   personal="personal-test", network_allow=[],
                   limits={"cpu": 1, "memory": "1G", "disk": "1G"},
                   sign_ins={"claudeAgent": ".claude", "codex": ".codex", "cursor": ".cursor"})
        copy = copies / name / "claudeAgent"
        inspection = json.dumps([{
            "Id": container, "Name": name, "ImageDigest": self.digest,
            "Config": {"Labels": {"banneret.sandbox": job["id"], "banneret.booking": name}},
            "State": {"Running": True},
            "HostConfig": {"UsernsMode": "auto", "NetworkMode": name},
            "NetworkSettings": {"Networks": {name: {}}},
            "Mounts": [{"Source": str(copy), "Destination": "/run/banneret-sign-ins/claudeAgent",
                        "Type": "bind", "RW": False}],
        }])
        def command(job, *args):
            return {"create": container, "ps": container, "container": inspection}.get(args[0], "")
        podman = Podman()
        info = {"store": {"graphRoot": str(home / "storage")}, "host": {"security": {"rootless": True}}}
        account = SimpleNamespace(pw_dir=str(home), pw_uid=os.getuid())
        with (patch("sandbox.booking_account", return_value=account),
              patch("sandbox.personal_runtime_root", return_value=copies),
              patch.object(podman, "personal_environment", return_value={}),
              patch.object(podman, "personal_command", return_value=json.dumps(info)),
              patch.object(podman, "clean_personal_network"),
              patch.object(podman, "command", side_effect=command),
              patch.object(podman, "verify_personal_network"),
              patch("sandbox_network.host_routes", return_value=[]),
              patch("sandbox_network.protected_network", return_value=nullcontext("c" * 64))):
            self.addCleanup(lambda: [path.chmod(0o700) for path in copies.glob("*/*")])
            self.assertEqual(podman.create(job), ["codex", "cursor"])
            self.assertEqual(os.listdir(copy), [".credentials.json"])
            self.assertEqual((copy / ".credentials.json").read_text(), "fake-claude-sign-in")
            self.assertEqual(stat.S_IMODE(copy.stat().st_mode), 0o555)
            self.assertEqual(stat.S_IMODE((copy / ".credentials.json").stat().st_mode), 0o444)
            self.assertEqual(stat.S_IMODE(copy.parent.stat().st_mode), 0o700)
            self.assertEqual(stat.S_IMODE(copies.stat().st_mode), 0o700)
            podman.verify(job)
            (home / ".claude").rename(home / ".old")
            (home / ".claude").mkdir()
            with self.assertRaisesRegex(RuntimeError, "sign-in source changed"):
                podman.verify(job)
            podman.clean_mounts(job)
        self.assertFalse(copy.parent.exists())
        self.assertEqual((home / ".old" / ".credentials.json").read_text(), "fake-claude-sign-in")

    def test_personal_sign_ins_skip_unsafe_sources(self):
        base = self.jobs.path.parent
        home, outside, copies = base / "owner-home", base / "outside", base / "copies"
        for folder in (home / ".claude", home / ".codex", home / ".cursor", outside, copies):
            folder.mkdir(parents=True)
        (home / ".claude" / ".credentials.json").write_text("x" * (SIGN_IN_FILE_LIMIT + 1))
        os.mkfifo(home / ".codex" / "auth.json")
        (home / ".cursor" / "auth.json").write_text("fake")
        (outside / "auth.json").write_text("fake")
        (home / ".linked").symlink_to(outside, target_is_directory=True)
        # Cursor has no known sign-in file, so nothing of its folder is copied.
        sign_ins = {"claudeAgent": ".claude", "codex": ".codex", "cursor": ".cursor"}
        self.assertEqual(copy_sign_ins(str(home), os.getuid(), copies, sign_ins),
                         ({}, ["claudeAgent", "codex", "cursor"]))
        for relative in (".linked", "../outside"):
            self.assertEqual(copy_sign_ins(str(home), os.getuid(), copies, {"codex": relative}),
                             ({}, ["codex"]))
        (home / ".claude" / ".credentials.json").write_text("fake")
        self.assertEqual(copy_sign_ins(str(home), os.getuid() + 1, copies, {"claudeAgent": ".claude"}),
                         ({}, ["claudeAgent"]))
        self.assertEqual(os.listdir(copies), [])

    def test_idle_timeout_is_local(self):
        key=self.accept()
        self.jobs.step(key,[])
        self.runtime.has_work.return_value=False
        self.jobs.now=lambda:302
        self.jobs.step(key,[])
        self.assertEqual(self.report.call_args.args[1]["reason"],"idle_limit")
        self.assertFalse(self.jobs.jobs)

    def test_stale_start_allows_reoffer(self):
        key=self.accept()
        self.report.side_effect=HTTPError("",409,"conflict",{},io.BytesIO(b'{"current":{"sandboxId":"sandbox","state":"waiting"}}'))
        self.jobs.step(key,[])
        self.runtime.start.assert_not_called()
        self.assertFalse(self.jobs.jobs)
        self.offer["offerId"]="second"
        self.assertNotEqual(key,self.accept())


if __name__=="__main__":
    unittest.main()
