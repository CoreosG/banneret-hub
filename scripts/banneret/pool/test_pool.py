import base64
import hashlib
import io
import json
import os
import runpy
import selectors
import sys
import subprocess
import tempfile
import unittest
from pathlib import Path
from urllib import request
from urllib.error import HTTPError
from unittest.mock import patch

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from facts import collect, quota_rows
from relay import add_seat_machines, join, revoke_seat_machine, signed_request
from provision import DATA, HOMES, checked_seat_policy, filesystem, provision, remove_seat
from sandbox import Bookings

KIT = Path(__file__).resolve().parent
REPO = KIT.parents[2]
POOL_UUID = "41b57f96-38cf-4fec-bc2c-956d4bc15410"
POOL = json.loads((REPO / "docs/banneret/relay-v1/examples/pool-config.json").read_text())


class SeatMachines(unittest.TestCase):
    def test_only_a_ready_seats_readable_join_names_its_machine(self):
        origin = "https://relay.example"
        key = hashlib.sha256(origin.encode()).hexdigest()[:16]
        with tempfile.TemporaryDirectory() as directory:
            homes = Path(directory)
            seats, rows = [], []
            for name, saved, state in (("joined", '{"machineId": "m_1"}', "ready_to_join"),
                                       ("leaving", '{"machineId": "m_2"}', "suspended"),
                                       ("broken", "{", "ready_to_join"),
                                       ("deep", "[" * 60000, "ready_to_join"),
                                       ("odd", '{"machineId": "not an id"}', "ready_to_join"),
                                       ("new", None, "ready_to_join")):
                relays = homes / name / ".banneret/userdata/banneret/relays"
                relays.mkdir(parents=True)
                if saved is not None:
                    (relays / (key + ".json")).write_text(saved)
                seats.append(dict(person="p_" + name, name=name, uid=os.getuid()))
                rows.append(dict(personId="p_" + name, state=state))
            add_seat_machines(rows, seats, origin, homes)
            self.assertEqual({row["personId"]: row.get("machineId") for row in rows if "machineId" in row},
                             {"p_joined": "m_1"})


class PoolKit(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.state = self.root / "var/lib/banneret-pool"
        self.state.mkdir(parents=True, mode=0o700)
        self.config = dict(hubVersion="0.1.1300", limits=POOL["hosts"][0], warnings=POOL["warnings"], sizes=POOL["sandboxes"]["sizes"])

    def write(self, path, value):
        file = self.root / path
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(value)

    def test_example_pool_policy(self):
        self.assertIs(POOL["enabled"], False)
        self.assertIs(POOL["queue_policy"], True)
        policy = POOL["sandboxes"]
        self.assertEqual(policy["wait_limit"], "2h")
        self.assertEqual(policy["time_limit"], "2h")
        self.assertEqual(policy["idle_limit"], "20m")
        self.assertEqual(policy["extension"], "never")
        self.assertNotIn("extend", policy)
        self.assertEqual(policy["per_person"], {"running": 1, "waiting": 1})

    def test_shared_enrolment_rejects_reserved_personal_host_id(self):
        credential = self.state / "credential.json"
        with patch("relay.post") as post:
            with self.assertRaisesRegex(ValueError, "cannot start with personal-"):
                join(credential, "https://relay.example", "personal-name", "1.0.0")
        post.assert_not_called()
        self.assertFalse(credential.exists())

    def test_seat_checks_the_current_host_file(self):
        local = self.config["limits"]
        policy = json.loads(json.dumps({"limits": local}))
        each = policy["limits"]["workspaceLimits"]["each"]
        each["disk"] = "61440M"
        self.assertEqual(checked_seat_policy(policy, local), policy)
        each["disk"] = "61441M"
        with self.assertRaisesRegex(ValueError, "disk"):
            checked_seat_policy(policy, local)

    def test_seat_requires_both_switches_on(self):
        local = self.config["limits"]
        for host_switch, relay_switch in (("off", "on"), ("on", "off")):
            with self.subTest(host=host_switch, relay=relay_switch):
                policy = {"limits": dict(local, workspaces=relay_switch)}
                with self.assertRaisesRegex(ValueError, "does not offer workspaces"):
                    checked_seat_policy(policy, dict(local, workspaces=host_switch))

    def test_measurements(self):
        seat = dict(person="alice", uid=1234, project=1234)
        sample = "some avg10=45 avg60=60 total=1\nfull avg10=0 avg60=0 total=1"
        for kind in ("cpu", "memory", "io"):
            self.write("proc/pressure/" + kind, sample)
        self.write("proc/meminfo", "MemAvailable: 123 kB\n")
        group = "sys/fs/cgroup/user.slice/"
        self.write(group + "memory.current", "30")
        self.write(group + "memory.max", "max")
        member = group + "user-1234.slice/"
        for filename, value in {"cpu.stat": "nr_periods 100\nnr_throttled 12", "pids.current": "9",
                                "pids.max": "10", "memory.max": "max", "memory.current": "500",
                                "memory.events": "oom_kill 0"}.items():
            self.write(member + filename, value)
        for kind in ("cpu", "memory", "io"):
            self.write(member + kind + ".pressure", sample)
        history = {}
        rows = quota_rows("#1234 99 0 100 00 [------]", 1024, 85)
        def facts(now, *, oom_kill=False):
            return collect(self.root, self.config, POOL["warnings"], [seat], [rows, rows],
                           history, "now", now, oom_kill=oom_kill)
        self.assertNotIn("oomKill", facts(0)["workspaces"][0]["resources"]["warnings"])
        self.write(member + "cpu.stat", "nr_periods 200\nnr_throttled 52")
        self.write(member + "memory.events", "oom_kill 1")
        report = facts(300, oom_kill=True)
        self.assertTrue(report["workspaces"][0]["resources"]["warnings"]["oomKill"])
        self.assertTrue(report["contention"]["busy"])
        self.assertEqual(report["contention"]["memAvailableBytes"], 123*1024)
        resources = report["workspaces"][0]["resources"]
        self.assertEqual(set(resources), {"notMeasured", "disk", "inodes", "warnings"})
        self.assertEqual(resources["disk"], dict(used=99*1024, limit=100*1024, warn=True))
        self.assertIsNone(resources["notMeasured"])
        self.assertTrue(all(resources["warnings"].values()))
        self.assertEqual(report["workspaces"][0]["state"], "ready_to_join")
        seat["removing"] = True
        self.assertEqual(facts(330)["workspaces"][0]["state"], "suspended")

    def test_unknown_backing_image_is_never_mounted_or_formatted(self):
        datadir = self.root / DATA[1:]
        datadir.mkdir(parents=True, mode=0o755)
        image = datadir / "member-homes.xfs"
        image.touch(mode=0o600)
        os.truncate(image, 1024**3)
        commands = []

        def fake(*args, optional=False):
            commands.append(args[0])
            if args[0] == "findmnt":
                return "ext4"
            if args[0] == "blkid":
                return "TYPE=xfs\nUUID=0c03702b-1e1e-4e16-bd19-da22bd39a481"
            self.fail(f"Unexpected command {args[0]}")

        with self.assertRaisesRegex(ValueError, "configured XFS UUID"):
            filesystem(self.root, "1G", POOL_UUID, fake, yes_format=True)
        self.assertEqual(commands, ["findmnt", "blkid"])

    def test_admin(self):
        (self.root / DATA[1:]).mkdir(parents=True, mode=0o755)
        calls = []
        accounts = {}
        def fake(*args, optional=False):
            calls.append(args)
            if args[0] == "findmnt":
                if args[-1] == "FSTYPE":
                    return "ext4" if args[3] == str(self.root / DATA[1:]) else ""
                return "xfs /dev/loop5 rw,prjquota" if any(a[0]=="mount" for a in calls) else ""
            if args[0] == "blkid":
                return f"TYPE=xfs\nUUID={POOL_UUID}"
            if args[0] == "losetup":
                return str(self.root / DATA[1:] / "member-homes.xfs")
            if args[0] == "fallocate":
                os.truncate(args[-1], 1024**3)
            if args[0] == "getent":
                return accounts.get(args[-1], "")
            if args[0] == "useradd":
                accounts["alice"] = "alice:x:1234:1234::" + str(self.root / HOMES[1:] / "alice") + ":/bin/bash"
            return ""
        def fail_service(*args, optional=False):
            if args[:2] == ("systemctl", "enable"):
                raise RuntimeError("service failed")
            return fake(*args, optional=optional)
        with patch("sys.stdin.isatty", return_value=False):
            with self.assertRaisesRegex(ValueError, "Formatting requires"):
                filesystem(self.root, "1G", POOL_UUID, fake)
        self.assertFalse(any(c[0] in ("fallocate", "mkfs.xfs", "mount") for c in calls))
        with patch("sys.stdin.isatty", return_value=True), patch("builtins.input", return_value="FORMAT"):
            filesystem(self.root, "1G", POOL_UUID, fake)
        self.assertTrue(any(c[:3] == ("mkfs.xfs", "-m", "uuid=" + POOL_UUID) for c in calls))
        with self.assertRaisesRegex(RuntimeError, "service failed"):
            provision(self.root, self.state, "p_alice", "alice", 1234, 24101, self.config, fail_service)
        self.assertFalse(json.loads((self.state/"seats.json").read_text())[0]["ready"])
        for _ in range(2):
            filesystem(self.root, "1G", POOL_UUID, fake)
            provision(self.root, self.state, "p_alice", "alice", 1234, 24101, self.config, fake)
        unit = (self.root/"etc/systemd/system/banneret-seat-1234.service").read_text()
        for setting in ("User=alice", "Slice=user-1234.slice", "BANNERET_POOL_HOST_ID=dev",
                        "--host 127.0.0.1 --port 24101"):
            self.assertIn(setting, unit)
        self.assertNotIn("BANNERET_PERSONA_DUTY_LOOP", unit)
        provision(self.root, self.state, "p_alice", "alice", 1234, 24101, self.config, fake, duty_loop=True)
        unit = (self.root/"etc/systemd/system/banneret-seat-1234.service").read_text()
        self.assertIn("\nEnvironment=BANNERET_PERSONA_DUTY_LOOP=1\nExecStart=", unit)
        with self.assertRaisesRegex(ValueError, "seat_duty_loop"):
            provision(self.root, self.state, "p_alice", "alice", 1234, 24101, self.config, fake, duty_loop="yes")
        self.assertIn(("systemctl", "enable", "--now", "banneret-seat-1234.service"), calls)
        with self.assertRaises(ValueError):
            provision(self.root, self.state, "p_bob", "bob", 1235, 24101, self.config, fake)
        slice_settings = (self.root/"etc/systemd/system/user-1234.slice.d/60-banneret.conf").read_text()
        self.assertIn("SocketBindAllow=tcp:24101", slice_settings)
        self.assertIn("SocketBindDeny=tcp:20000-29999", slice_settings)
        for command in ("mkfs.xfs", "mount", "useradd"):
            self.assertEqual(sum(c[0] == command for c in calls), 1)
        with self.assertRaises(ValueError):
            provision(self.root, self.state, "p_eve", "alice", 1234, 24101, self.config, fake)
        self.assertIn("CPUQuota=400%", (self.root/"etc/systemd/system/user-1234.slice.d/60-banneret.conf").read_text())

    def two_seats(self):
        """Provision alice and bob against a fake host. Returns the command runner and its call log."""
        calls, accounts = [], {}
        homes = self.root / HOMES[1:]
        homes.mkdir(parents=True)
        def fake(*args, optional=False):
            calls.append(args)
            if args[0] == "findmnt":
                return "xfs /dev/loop5 rw,prjquota"
            if args[0] == "losetup":
                return str(self.root / DATA[1:] / "member-homes.xfs")
            if args[0] == "getent":
                return accounts.get(args[-1], "")
            if args[0] == "useradd":
                accounts[args[-1]] = f"{args[-1]}:x:{args[3]}:{args[3]}::{homes / args[-1]}:/bin/bash"
            return ""
        for name, uid, port in (("alice", 1234, 24101), ("bob", 1235, 24102)):
            provision(self.root, self.state, "p_" + name, name, uid, port, self.config, fake)
            (homes / name / "notes").write_text(name)
        calls.clear()
        return fake, calls

    def seat_record(self, person):
        return next(s for s in json.loads((self.state / "seats.json").read_text()) if s["person"] == person)

    def test_removing_a_seat_touches_only_that_seat_and_can_be_repeated(self):
        fake, calls = self.two_seats()
        homes, units = self.root / HOMES[1:], self.root / "etc/systemd/system"
        (homes / "alice").chmod(0o755)
        bob = [units / "banneret-seat-1235.service", units / "user-1235.slice.d/60-banneret.conf",
               homes / "bob/notes"]
        before = [path.read_text() for path in bob], self.seat_record("p_bob")
        revoked = []
        def remove():
            remove_seat(self.root, self.state, "p_alice", call=fake,
                        revoke=lambda home, uid: revoked.append((home, uid)) or True)

        remove()
        self.assertIn(("systemctl", "disable", "--now", "banneret-seat-1234.service"), calls)
        self.assertIn(("usermod", "--lock", "--expiredate", "1", "--shell", "/usr/sbin/nologin", "alice"), calls)
        self.assertFalse((units / "banneret-seat-1234.service").exists())
        self.assertFalse((units / "user-1234.slice.d").exists())
        self.assertEqual((homes / "alice").stat().st_mode & 0o777, 0o700)
        self.assertEqual((homes / "alice/notes").read_text(), "alice")
        self.assertEqual(revoked, [(homes / "alice", 1234)])
        record = self.seat_record("p_alice")
        self.assertTrue(record["removed"])
        self.assertFalse(record["ready"])
        self.assertNotIn("removing", record)

        remove()
        self.assertEqual(self.seat_record("p_alice"), record)
        self.assertEqual(([path.read_text() for path in bob], self.seat_record("p_bob")), before)
        self.assertFalse(any("bob" in str(part) or "1235" in str(part) for call in calls for part in call))
        self.assertFalse(any(call[0] == "xfs_quota" for call in calls))

        with self.assertRaisesRegex(ValueError, "no seat"):
            remove_seat(self.root, self.state, "p_eve", call=fake, revoke=lambda *_: True)
        # The place and the port are free again; the locked account keeps its login and UID.
        self.config["limits"] = dict(self.config["limits"],
                                     workspaceLimits=dict(self.config["limits"]["workspaceLimits"], max=2))
        with self.assertRaisesRegex(ValueError, "identity conflict"):
            provision(self.root, self.state, "p_carol", "alice", 1236, 24101, self.config, fake)
        provision(self.root, self.state, "p_carol", "carol", 1236, 24101, self.config, fake)

    def test_purge_waits_for_revocation_and_deletes_only_that_home(self):
        fake, calls = self.two_seats()
        homes = self.root / HOMES[1:]
        def unreachable(*_):
            raise OSError("relay unreachable")
        with self.assertRaisesRegex(RuntimeError, "could not be revoked"):
            remove_seat(self.root, self.state, "p_alice", purge=True, call=fake, revoke=unreachable)
        self.assertTrue(self.seat_record("p_alice")["removed"])
        self.assertTrue((homes / "alice/notes").exists())
        for _ in range(2):
            remove_seat(self.root, self.state, "p_alice", purge=True, call=fake, revoke=lambda *_: True)
        self.assertFalse((homes / "alice").exists())
        self.assertEqual((homes / "bob/notes").read_text(), "bob")
        self.assertEqual([call[3] for call in calls if call[0] == "xfs_quota"],
                         [f"project -C -p {homes / 'alice'} 1234", "limit -p bhard=0 1234"])
        self.assertTrue(self.seat_record("p_alice")["purged"])

    def test_seat_removal_waits_for_the_pool_service_to_end_its_sandboxes(self):
        fake, calls = self.two_seats()
        job = dict(id="s1", offer="o1", login="alice", uid=1234, size="small", phase="running",
                   reason=None, boot="b")
        other = dict(job, id="s2", offer="o2", login="bob", uid=1235)
        self.write("var/lib/banneret-pool/bookings.json", json.dumps(dict(one=job, two=other)))
        with self.assertRaisesRegex(RuntimeError, "still has sandboxes: s1"):
            remove_seat(self.root, self.state, "p_alice", call=fake, pause=lambda _: None,
                        revoke=lambda *_: True)
        self.assertTrue(self.seat_record("p_alice")["removing"])
        self.assertFalse(any(call[0] in ("usermod", "systemctl", "loginctl") for call in calls))
        with self.assertRaisesRegex(ValueError, "being removed"):
            provision(self.root, self.state, "p_alice", "alice", 1234, 24101, self.config, fake)

        class Runtime:
            def verify(self, job):
                pass
        bookings = Bookings(self.state, dict(runner={}), Runtime(), None, "b")
        bookings.end_accounts({"alice"})
        self.assertEqual((bookings.jobs["one"]["phase"], bookings.jobs["one"]["reason"]), ("ending", "cancelled"))
        self.assertEqual(bookings.jobs["two"]["phase"], "running")

        def cleaned(_):
            self.write("var/lib/banneret-pool/bookings.json", json.dumps(dict(two=other)))
        remove_seat(self.root, self.state, "p_alice", call=fake, pause=cleaned, revoke=lambda *_: True)
        self.assertTrue(self.seat_record("p_alice")["removed"])

    def test_removed_seat_leaves_the_host_report(self):
        origin = "http://127.0.0.1:1"
        self.config["origin"] = origin
        self.write("etc/banneret-pool.json", json.dumps(self.config))
        self.write("var/lib/banneret-pool/credential.json", json.dumps(dict(
            host=self.config["limits"]["id"], origin=origin)))
        self.write("var/lib/banneret-pool/seats.json", json.dumps([
            dict(person="p_alice", name="alice", uid=1234, project=1234, ready=False, removed=True),
            dict(person="p_bob", name="bob", uid=1235, project=1235, ready=True)]))
        reported = []

        def post(_state, path, body, enrolled):
            reported.extend(seat["personId"] for seat in body["workspaces"])
            return {"warnings": POOL["warnings"], "directives": [], "flags": []}

        argv = [str(KIT/"banneret"), "pool", "agent", "--apply", "--once", "--root", str(self.root)]
        with patch.object(sys, "argv", argv), patch("relay.post", side_effect=post):
            runpy.run_path(str(KIT/"banneret"), run_name="__main__")
        self.assertEqual(reported, ["p_bob"])

    def test_ready_seat_keeps_reporting_after_oom_flag_is_disabled(self):
        origin = "http://127.0.0.1:1"
        self.config["origin"] = origin
        self.write("etc/banneret-pool.json", json.dumps(self.config))
        self.write("var/lib/banneret-pool/credential.json", json.dumps(dict(
            host=self.config["limits"]["id"], origin=origin)))
        self.write("var/lib/banneret-pool/seats.json", json.dumps([
            dict(person="p_alice", uid=1234, project=1234, ready=True)]))
        flags = ["oom_kill"]
        reports = []

        def post(_state, path, body, enrolled):
            self.assertEqual(path, "facts")
            self.assertTrue(enrolled)
            found = "oomKill" in body["workspaces"][0]["resources"]["warnings"]
            reports.append(found)
            if found and not flags:
                raise HTTPError(origin, 400, "malformed", {}, None)
            return {"warnings": POOL["warnings"], "directives": [], "flags": flags.copy()}

        argv = [str(KIT/"banneret"), "pool", "agent", "--apply", "--once", "--root", str(self.root)]
        with patch.object(sys, "argv", argv), patch("relay.post", side_effect=post):
            runpy.run_path(str(KIT/"banneret"), run_name="__main__")
            flags.clear()
            runpy.run_path(str(KIT/"banneret"), run_name="__main__")
            self.assertEqual(json.loads((self.state/"policy.json").read_text())["flags"], [])
            runpy.run_path(str(KIT/"banneret"), run_name="__main__")

        self.assertEqual(reports, [False, True, False, False])

    def fake_relay(self, config):
        """Start the loopback relay fake. Returns its origin and a line reader for child processes."""
        self.write("fake.json", json.dumps(config))
        def stop(proc):
            if proc.poll() is None:
                proc.terminate()
            proc.wait(timeout=10)
            proc.stdout.close()
        def line(proc):
            with selectors.DefaultSelector() as sel:
                sel.register(proc.stdout, selectors.EVENT_READ)
                self.assertTrue(sel.select(20), "timed out waiting for process")
            return proc.stdout.readline().strip()
        relay = subprocess.Popen(["node", "packages/banneret-relay-fake/src/bin.ts", "--quiet",
                                  "--config", self.root/"fake.json"], cwd=REPO, stdout=subprocess.PIPE, text=True)
        self.addCleanup(stop, relay)
        return line(relay), line, stop

    def confirm(self, origin, pairing, code, login, role):
        body = json.dumps(dict(code=code, person=dict(login=login, role=role))).encode()
        with request.urlopen(request.Request(origin+"/conformance/v1/pairings/"+pairing+"/confirm",
                              data=body, headers={"Content-Type":"application/json"})) as response:
            self.assertEqual(response.status, 200)

    def test_revoked_seat_machine_can_no_longer_call_the_relay(self):
        origin, _, _ = self.fake_relay({})
        seed = bytes(range(32))
        public = Ed25519PrivateKey.from_private_bytes(seed).public_key().public_bytes(
            serialization.Encoding.Raw, serialization.PublicFormat.Raw)
        state = dict(origin=origin, key=base64.b64encode(seed).decode())
        start = signed_request(state, "POST", "/relay/v1/enroll/start", dict(
            publicKey=base64.b64encode(public).decode(),
            machine=dict(environmentId="seat-alice", label="seat", kind="server", hostname="dev", os="Linux",
                         hubVersion="0.1.1300", policyFingerprint=None, sandbox=dict(enabled=False, image=None))),
            enrolled=False)
        self.confirm(origin, start["pairingId"], start["confirmCode"], "alice", "member")
        approved = signed_request(state, "POST", "/relay/v1/enroll/poll",
                                  {"pairingId": start["pairingId"]}, enrolled=False)
        state.update(token=approved["token"], machineId=approved["machineId"])
        home, uid = self.root / "home", os.getuid()
        self.assertFalse(revoke_seat_machine(origin, home, uid))

        key_id = hashlib.sha256(origin.encode()).hexdigest()[:16]
        data = "home/.banneret/userdata/"
        self.write(data + f"banneret/relays/{key_id}.json",
                   json.dumps(dict(state="configured", machineId=approved["machineId"], relayOrigin=origin)))
        self.write(data + f"secrets/banneret-relay-token-{key_id}.bin", approved["token"])
        (self.root / data / f"secrets/banneret-relay-key-{key_id}.bin").write_bytes(seed)
        signed_request(state, "GET", "/relay/v1/capabilities")
        with self.assertRaisesRegex(ValueError, "the seat owns"):
            revoke_seat_machine(origin, home, uid + 1)
        self.assertTrue(revoke_seat_machine(origin, home, uid))
        with self.assertRaises(HTTPError) as refused:
            signed_request(state, "GET", "/relay/v1/capabilities")
        self.assertEqual(refused.exception.code, 401)
        refused.exception.close()
        # A second run finds the token already revoked.
        self.assertTrue(revoke_seat_machine(origin, home, uid))

        token = self.root / data / f"secrets/banneret-relay-token-{key_id}.bin"
        token.unlink()
        token.symlink_to(self.root / "fake.json")
        with self.assertRaises(OSError):
            revoke_seat_machine(origin, home, uid)

    def seat_join(self, origin, **saved):
        key_id = hashlib.sha256(origin.encode()).hexdigest()[:16]
        data = "home/.banneret/userdata/"
        self.write(data + f"banneret/relays/{key_id}.json", json.dumps(dict(relayOrigin=origin, **saved)))
        self.write(data + f"secrets/banneret-relay-token-{key_id}.bin", "token")
        (self.root / data / f"secrets/banneret-relay-key-{key_id}.bin").write_bytes(bytes(32))

    def test_seat_joined_at_another_address_is_not_reported_as_never_joined(self):
        home, uid = self.root / "home", os.getuid()
        # A Hub that left keeps its file, with no machine in it.
        self.seat_join("https://old.example.test", state="none")
        self.assertFalse(revoke_seat_machine("https://relay.example.test", home, uid))
        self.seat_join("https://relay.example.test:443", state="configured", machineId="m_alice")
        with self.assertRaisesRegex(ValueError, "an address other than https://relay.example.test"):
            revoke_seat_machine("https://relay.example.test", home, uid)

    def test_relay_that_no_longer_knows_the_seat_machine_counts_as_revoked(self):
        origin = "https://relay.example.test"
        self.seat_join(origin, state="configured", machineId="m_alice")
        def revoke(status, code):
            body = io.BytesIO(json.dumps(dict(error=dict(code=code))).encode())
            with patch("relay.signed_request", side_effect=HTTPError(origin, status, "", {}, body)):
                return revoke_seat_machine(origin, self.root / "home", os.getuid())
        for status, code in ((404, "not_found"), (401, "unauthenticated"), (401, "token_revoked")):
            self.assertTrue(revoke(status, code), code)
        for status, code in ((401, "clock_skew"), (403, "forbidden"), (503, "unavailable")):
            with self.assertRaises(HTTPError, msg=code):
                revoke(status, code)

    def test_founder_join_and_report(self):
        origin, line, stop = self.fake_relay(dict(pool={**POOL, "enabled": True}))
        self.config["origin"] = origin
        # The relay ceiling is lower than the local offer.
        self.config["limits"] = dict(self.config["limits"], sandbox_slots=dict(small=5, large=2))
        self.write("var/lib/banneret-pool/seats.json", json.dumps([
            dict(person="p_alice", name="alice", uid=1234, project=1234, ready=True)]))
        self.write("quota-b", "#1234 91 0 100 00 [------]")
        self.write("quota-i", "#1234 4 0 0 00 [------]")
        self.write("etc/banneret-pool.json", json.dumps(self.config))
        def cli(*args):
            # This interpreter has the dependencies; the shebang's system Python may not.
            return [sys.executable, KIT/"banneret", "pool", *args, "--root", self.root, "--apply"]
        joining = subprocess.Popen(cli("join"), stdout=subprocess.PIPE, text=True)
        self.addCleanup(stop, joining)
        url, code = line(joining).split()[-2:]
        self.confirm(origin, url.split("pairing=")[1], code, "maintainer", "founder")
        self.assertEqual(joining.wait(timeout=15), 0)
        subprocess.run(cli("agent", "--once"), check=True)
        self.assertEqual(json.loads((self.state/"policy.json").read_text())["limits"], POOL["hosts"][0])
        self.assertEqual((self.state/"credential.json").stat().st_mode & 0o777, 0o600)


if __name__ == "__main__":
    unittest.main()
