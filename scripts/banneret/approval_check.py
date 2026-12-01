#!/usr/bin/env python3
"""Approval check for a pull request.

A pull request that adds, changes or deletes a record marked as approved needs an approving review, on its current
head, from someone the CODEOWNERS file lists. A record is marked approved by a status line that starts "Approved:
approving review" (see docs/hub/INDEX.md), by "Status: approved", or by "Kind: approved decision". Records
pending approval and every other change pass without one. A deleted record counts when its version on --base was
marked approved.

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
    r"^(?:- \*\*Kind:\*\*\s*approved decision\b|(?:- )?\*\*Status:\*\*\s*approved\b|Approved: approving review\b)",
    re.M | re.I,
)
VERDICTS = {"APPROVED", "CHANGES_REQUESTED", "DISMISSED"}
COMMENT_RE = re.compile(r"<!--.*?-->", re.S)


def is_approved(text: str) -> bool:
    return bool(APPROVED_RE.search(COMMENT_RE.sub("", text)))


def base_text(base: str, name: str) -> str:
    """The file's content on the base commit, or "" if it is not there. A git failure stops the check."""
    def git(*command: str) -> str:
        return subprocess.run(["git", *command], check=True, capture_output=True, encoding="utf-8").stdout

    return git("show", f"{base}:{name}") if git("ls-tree", base, "--", name) else ""


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--changed", required=True)
    parser.add_argument("--reviews", required=True)
    parser.add_argument("--head", required=True)
    parser.add_argument("--base", required=True, help="base commit, read for deleted records")
    parser.add_argument("--codeowners", default=".github/CODEOWNERS")
    parser.add_argument("--approvers", default="", help="extra logins, comma-separated (expanded teams)")
    parser.add_argument("--paths", nargs="+", required=True)
    args = parser.parse_args()

    changed = [line.strip() for line in Path(args.changed).read_text(encoding="utf-8").splitlines() if line.strip()]
    needs = []
    for name in changed:
        path = Path(name)
        if path.suffix != ".md" or not any(name.startswith(prefix.rstrip("/") + "/") for prefix in args.paths):
            continue
        if is_approved(path.read_text(encoding="utf-8") if path.exists() else base_text(args.base, name)):
            needs.append(name)
    if not needs:
        print("approval-check: no approved record is added, changed or deleted; no approval needed")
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
    print("approval-check: these records are or were marked approved, so this pull request needs an "
          "approving review on its current head from someone with approval rights:")
    for name in needs:
        print(f"  {name}")
    return 1


if __name__ == "__main__":
    sys.exit(main())
