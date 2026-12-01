"""Tests for approval_check.py: python3 scripts/banneret/test_approval_check.py"""
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parent / "approval_check.py"
RECORD = "docs/hub/decisions/CHAT-01-example.md"
CONFIG = "scripts/banneret/approval.json"
APPROVED = "# CHAT-01\n\n**Status:** Approved decision · 2026-01-01\n"
PENDING = "# CHAT-01\n\n**Status:** Pending approval.\n"
# A hook's GIT_DIR must not point these fixtures at a real repository.
ENV = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}


class ApprovalCheck(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.git("init", "-q")
        self.write(".github/CODEOWNERS", "/docs/hub/ @ada-example\n")

    def git(self, *command):
        identity = ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false"]
        return subprocess.run(["git", *identity, *command], cwd=self.root, env=ENV, check=True,
                              capture_output=True, text=True).stdout.strip()

    def write(self, name, text):
        path = self.root / name
        if text is None:
            path.unlink()
            return
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")

    def check(self, before, after, mode="review", head_mode=None, reviews=()):
        """Commit `before` and the mode as the base, put `after` in the checkout, and run the check."""
        if before is not None:
            self.write(RECORD, before)
        if mode is not None:
            self.write(CONFIG, json.dumps({"approvalMode": mode}))
        self.git("add", "-A")
        self.git("commit", "-qm", "base", "--allow-empty")
        base = self.git("rev-parse", "HEAD")
        if after != before:
            self.write(RECORD, after)
        if head_mode is not None:
            self.write(CONFIG, json.dumps({"approvalMode": head_mode}))
        self.write("changed.txt", RECORD + "\n")
        self.write("reviews.json", json.dumps(list(reviews)))
        run = subprocess.run(
            [sys.executable, str(SCRIPT), "--changed", "changed.txt", "--reviews", "reviews.json", "--head", "h1",
             "--base", base, "--paths", "docs/hub/decisions", "docs/hub/prd"],
            cwd=self.root, env=ENV, capture_output=True, text=True)
        return run.returncode, run.stdout + run.stderr

    def review(self, login="ada-example", state="APPROVED", commit="h1"):
        return {"user": {"login": login}, "state": state, "commit_id": commit}

    def assert_lists(self, action, before, after):
        code, out = self.check(before, after, mode="merge")
        self.assertEqual(code, 0, out)
        self.assertIn(f"{action}: {RECORD}", out)

    def test_merge_lists_an_added_record(self):
        self.assert_lists("adds", None, APPROVED)

    def test_merge_lists_a_changed_record(self):
        self.assert_lists("changes", APPROVED, APPROVED + "More.\n")

    def test_merge_lists_an_unmarked_record(self):
        self.assert_lists("un-marks", APPROVED, PENDING)

    def test_merge_lists_a_deleted_record(self):
        self.assert_lists("deletes", APPROVED, None)

    def test_review_needs_approval_to_unmark_a_record(self):
        code, out = self.check(APPROVED, PENDING)
        self.assertEqual(code, 1, out)
        self.assertIn(f"un-marks: {RECORD}", out)

    def test_review_needs_approval_to_add_a_record(self):
        self.assertEqual(self.check(None, APPROVED)[0], 1)

    def test_review_passes_with_an_owner_approval_on_the_head(self):
        self.assertEqual(self.check(APPROVED, PENDING, reviews=[self.review()])[0], 0)

    def test_review_refuses_a_stale_or_unlisted_approval(self):
        reviews = [self.review(commit="old"), self.review(login="someone-else")]
        self.assertEqual(self.check(None, APPROVED, reviews=reviews)[0], 1)

    def test_pending_records_need_nothing(self):
        self.assertEqual(self.check(PENDING, PENDING + "More.\n")[0], 0)

    def test_every_approved_form_is_a_record(self):
        for line in ("**Status:** Approved: approving review in pull request #1, 2026-01-01.",
                     "Approved: approving review in pull request #1, 2026-01-01.",
                     "Approved PRD · 2026-01-01", "Approved decision · 2026-01-01",
                     "- **Kind:** approved decision"):
            with self.subTest(line):
                self.setUp()
                self.assertEqual(self.check(None, f"## Status\n\n{line}\n")[0], 1)

    def test_a_status_line_ending_in_approved_is_a_record(self):
        for line in ("**Status:** Approved", "**Status:** approved by the owner", "**Status:** Approved.",
                     "**Status:** Approved, partly built.", "**Status:** Approved\u00b7 2026-01-01",
                     "- **Status:** Approved · 2026-01-01"):
            with self.subTest(line):
                self.setUp()
                self.assertEqual(self.check(None, f"## Status\n\n{line}\n")[0], 1)

    def test_a_longer_word_is_not_approved(self):
        for line in ("**Status:** approved-ish", "**Status:** approvedly", "**Status:** Approved?"):
            with self.subTest(line):
                self.setUp()
                self.assertEqual(self.check(None, f"## Status\n\n{line}\n")[0], 0)

    def test_a_fenced_example_is_not_a_record(self):
        line = "Approved decision · 2026-01-01"
        for text in (f"```\n{line}\n```\n", f"~~~markdown\n{line}\n~~~\n", f"  ```md\n{line}\n  ```\n",
                     f"````\n```\n{line}\n```\n````\n", f"```\n~~~\n{line}\n```\n", f"```\n{line}\n"):
            with self.subTest(text):
                self.setUp()
                self.assertEqual(self.check(None, PENDING + text)[0], 0)

    def test_a_status_line_outside_a_fence_is_a_record(self):
        for text in (f"```\nexample\n```\n\n{APPROVED}", f"{APPROVED}\n```\nexample\n```\n",
                     f"```\n<!--\n```\n\n{APPROVED}\n<!-- note -->\n", f"<!--\n```\n-->\n\n{APPROVED}",
                     f"``` inline ``` code\n\n{APPROVED}"):
            with self.subTest(text):
                self.setUp()
                self.assertEqual(self.check(None, text)[0], 1)

    def test_the_head_cannot_switch_the_mode(self):
        self.assertEqual(self.check(None, APPROVED, mode="review", head_mode="merge")[0], 1)

    def test_the_head_mode_does_not_count_while_the_base_has_none(self):
        self.assertEqual(self.check(None, APPROVED, mode=None, head_mode="merge")[0], 1)

    def test_no_mode_means_review(self):
        self.assertEqual(self.check(None, APPROVED, mode=None)[0], 1)

    def test_an_unknown_mode_fails(self):
        code, out = self.check(None, APPROVED, mode="off")
        self.assertEqual(code, 1, out)
        self.assertIn("must be one of", out)

    def test_an_unreadable_config_fails_without_a_traceback(self):
        for text in ("{not json", '["merge"]', '"merge"', "null", "{}", '{"approvalMode": ["merge"]}'):
            with self.subTest(text):
                self.setUp()
                self.write(CONFIG, text)
                code, out = self.check(None, APPROVED, mode=None)
                self.assertEqual(code, 1, out)
                self.assertIn("must be one of", out)
                self.assertNotIn("Traceback", out)


if __name__ == "__main__":
    unittest.main()
