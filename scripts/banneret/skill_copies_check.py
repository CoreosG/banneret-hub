#!/usr/bin/env python3
"""Shared-skill copies check.

A shared skill has one canonical source. This repository lists each copy it carries in .agents/skills.lock.json:

    {"kb-research": {"canonical": "<where the skill is changed>", "sha256": "<digest of that folder>"}}

This check fails when a listed copy's digest differs from the lock, so a copy cannot be edited by accident.
When a copy is updated on purpose, run with --write to print the digests and put the new one in the lock.
Standard library only.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import sys
from pathlib import Path


def digest(folder: Path) -> str:
    h = hashlib.sha256()
    for path in sorted(p for p in folder.rglob("*") if p.is_file()):
        h.update(path.relative_to(folder).as_posix().encode() + b"\0" + path.read_bytes() + b"\0")
    return h.hexdigest()


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--skills", default=".agents/skills")
    parser.add_argument("--lock", default=".agents/skills.lock.json")
    parser.add_argument("--write", action="store_true", help="print digests of every skill folder")
    args = parser.parse_args()
    root = Path(args.skills)
    if args.write:
        print(json.dumps({p.name: digest(p) for p in sorted(root.iterdir()) if p.is_dir()}, indent=2))
        return 0
    lock = json.loads(Path(args.lock).read_text(encoding="utf-8")) if Path(args.lock).exists() else {}
    bad = 0
    for name, entry in sorted(lock.items()):
        folder = root / name
        if not folder.is_dir():
            print(f"skill-copies: {name} is in the lock but missing"); bad += 1
        elif digest(folder) != entry["sha256"]:
            print(f"skill-copies: {name} differs from its canonical copy in {entry['canonical']}; "
                  f"if the change is on purpose, run `--write` and update the lock"); bad += 1
    print(f"skill-copies: {len(lock)} shared skill(s) checked, {bad} problem(s)")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
