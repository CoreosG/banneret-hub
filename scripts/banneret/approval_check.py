#!/usr/bin/env python3
"""Approval check for a pull request.

The check lists every approved record a pull request adds, changes, un-marks or deletes. A record is marked
approved by a status line that starts "Approved: approving review", "Approved decision ·" or "Approved PRD ·",
by "Status: approved", or by "Kind: approved decision". Lines in HTML comments and fenced code blocks do not
count. A record counts when its version on --base or on the head is marked approved.

approvalMode in scripts/banneret/approval.json sets what the list means:

    merge   Merging after CI passes is the approval. The check always passes.
    review  A listed record needs an approving review, on the current head, from someone the CODEOWNERS file lists.

The mode is read only from --base, so a pull request cannot switch its own check. With no config on the base the
mode is review, whatever the head carries.

    git diff --name-only "$BASE"...HEAD > changed.txt
    gh api "repos/$REPO/pulls/$PR/reviews" --paginate > reviews.json
    python3 scripts/banneret/approval_check.py --changed changed.txt --reviews reviews.json --head "$HEAD_SHA" \
        --base "$BASE_SHA" --codeowners .github/CODEOWNERS --paths docs/hub/decisions docs/hub/prd

Team entries in CODEOWNERS (@org/team) must be expanded to logins by the workflow before this runs
(--approvers a,b,c), because a team's members cannot be read from the file.
Standard library only. Exit 0 = may merge, 1 = approval missing.
"""
from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from pathlib import Path

APPROVED_RE = re.compile(
    r"^(?:- \*\*Kind:\*\*\s*approved decision\b|(?:- )?\*\*Status:\*\*\s*approved(?=[ \t\u00b7.,]|$)"
    r"|(?:(?:- )?\*\*Status:\*\*\s*)?Approved: approving review\b|Approved (?:decision|PRD) \u00b7)",
    re.M | re.I,
)
CONFIG = "scripts/banneret/approval.json"
MODES = ("merge", "review")
VERDICTS = {"APPROVED", "CHANGES_REQUESTED", "DISMISSED"}
# One pass, so whichever opens first wins: a fence marker in a comment, or "<!--" in a fenced block, opens nothing.
# As in Markdown, a fence closes on at least as many of its own character, and an unclosed one runs to the end.
SKIPPED_RE = re.compile(
    r"<!--.*?-->"
    r"|^ {0,3}(?P<fence>`{3,}(?=[^`\n]*$)|~{3,}(?!~))"
    r".*?(?:^ {0,3}(?P=fence)(?:(?<=`)`*|(?<=~)~*)[ \t]*$|\Z)",
    re.M | re.S,
)


def is_approved(text: str) -> bool:
    return bool(APPROVED_RE.search(SKIPPED_RE.sub("", text)))


def base_text(base: str, name: str) -> str:
    """The file's content on the base commit, or "" if it is not there. A git failure stops the check."""
    def git(*command: str) -> str:
        return subprocess.run(["git", *command], check=True, capture_output=True, encoding="utf-8").stdout

    return git("show", f"{base}:{name}") if git("ls-tree", base, "--", name) else ""


def record_change(base: str, name: str) -> str:
    """What the pull request does to an approved record, or "" if neither version is marked approved."""
    was_approved = is_approved(base_text(base, name))
    path = Path(name)
    if not path.exists():
        return "deletes" if was_approved else ""
    if is_approved(path.read_text(encoding="utf-8")):
        return "changes" if was_approved else "adds"
    return "un-marks" if was_approved else ""


def approval_mode(base: str) -> str:
    text = base_text(base, CONFIG)
    if not text:
        return "review"
    try:
        config = json.loads(text)
    except json.JSONDecodeError:
        config = None
    mode = config.get("approvalMode") if isinstance(config, dict) else None
    if mode not in MODES:
        raise SystemExit(f"approval-check: approvalMode in {CONFIG} must be one of: {', '.join(MODES)}")
    return mode


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--changed", required=True)
    parser.add_argument("--reviews", required=True)
    parser.add_argument("--head", required=True)
    parser.add_argument("--base", required=True, help="base commit, read for the old records and the mode")
    parser.add_argument("--codeowners", default=".github/CODEOWNERS")
    parser.add_argument("--approvers", default="", help="extra logins, comma-separated (expanded teams)")
    parser.add_argument("--paths", nargs="+", required=True)
    args = parser.parse_args()

    changed = [line.strip() for line in Path(args.changed).read_text(encoding="utf-8").splitlines() if line.strip()]
    records = []
    for name in changed:
        if Path(name).suffix != ".md" or not any(name.startswith(prefix.rstrip("/") + "/") for prefix in args.paths):
            continue
        action = record_change(args.base, name)
        if action:
            records.append((action, name))
    if not records:
        print("approval-check: no approved record is added, changed, un-marked or deleted")
        return 0
    print("approval-check: approved records in this pull request:")
    for action, name in records:
        print(f"  {action}: {name}")
    if approval_mode(args.base) == "merge":
        print("approval-check: approvalMode is merge, so merging this pull request after CI passes approves this")
        return 0

    approvers = {a.strip().lower() for a in args.approvers.split(",") if a.strip()}
    owners = Path(args.codeowners)
    if owners.exists():
        approvers |= {m.lower() for m in re.findall(r"@([\w-]+)(?![\w/-])", owners.read_text(encoding="utf-8"))}
    if not approvers:
        print("approval-check: no approver is configured (CODEOWNERS is missing or empty)")
        return 1

    latest: dict[str, dict] = {}
    for review in json.loads(Path(args.reviews).read_text(encoding="utf-8")):
        if review.get("state") in VERDICTS:   # a later comment does not withdraw an approval
            latest[(review.get("user") or {}).get("login", "").lower()] = review   # the API returns them oldest first
    approved_by = [login for login, review in latest.items()
                   if login in approvers and review.get("state") == "APPROVED" and review.get("commit_id") == args.head]
    if approved_by:
        print(f"approval-check: approved on this head by {', '.join(sorted(approved_by))}")
        return 0
    print("approval-check: approvalMode is review, so this pull request needs an approving review on its current "
          "head from someone with approval rights")
    return 1


if __name__ == "__main__":
    sys.exit(main())
