#!/usr/bin/env python3
"""Behaviour-change check for a pull request.

A PR that touches code paths must either update the map or declare that behaviour did not change.
Standard library only. Reads the PR body from a file and the changed paths from stdin (one per line):

    git diff --name-only "$BASE"...HEAD |
        python3 scripts/banneret/pr_map_check.py --body pr-body.txt --config scripts/banneret/map-check.json

Config:
    codePaths  globs that count as code (a PR touching none of them passes)
    mapPaths   globs for map pages
"""
from __future__ import annotations

import argparse
import fnmatch
import json
import re
import sys
from pathlib import Path

COMMENT_RE = re.compile(r"<!--.*?-->", re.S)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--body", required=True)
    parser.add_argument("--config", required=True)
    args = parser.parse_args()
    config = json.loads(Path(args.config).read_text(encoding="utf-8"))
    body = COMMENT_RE.sub("", Path(args.body).read_text(encoding="utf-8"))
    changed = [line.strip() for line in sys.stdin if line.strip()]

    def touched(globs: list[str]) -> list[str]:
        return [p for p in changed if any(fnmatch.fnmatch(p, g) for g in globs)]

    if not touched(config["codePaths"]):
        print("map-check: no code paths changed; nothing to check")
        return 0

    declared = re.search(r"^No behaviour change:\s*(\S.{9,})$", body, re.M | re.I)
    map_line = re.search(r"^Map:\s*(\S.*)$", body, re.M)
    if declared and map_line:
        print("map-check: write either 'Map:' or 'No behaviour change:', not both")
        return 1
    if declared:
        print(f"map-check: declared no behaviour change: {declared.group(1).strip()}")
        return 0
    if not map_line:
        print("map-check: this PR changes code. Add 'Map: <where the map changed>' or "
              "'No behaviour change: <reason>' to the PR description.")
        return 1

    if not touched(config["mapPaths"]):
        print("map-check: the PR says the map changed, but no map page is in the diff")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
