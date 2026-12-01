#!/usr/bin/env python3
"""Document structure checks.

A contract file names the folders to check.
Standard library only. Exit 0 = clean, 1 = findings, 2 = bad contract.

    python3 scripts/banneret/kb_checks.py --root . --contract scripts/banneret/kb-contract.json
    python3 scripts/banneret/kb_checks.py --root . --contract scripts/banneret/kb-contract.json --text-file pr-body.txt

--text-file runs only the raw-quote check on a PR body or a commit-message dump.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
from pathlib import Path

STATUSES = {"proposed", "accepted", "superseded", "rejected"}
PRD_LIVE = {"draft", "approved", "rejected"}
APPROVAL_RE = re.compile(r"Approved by @?[\w][\w .-]*? on \d{4}-\d\d-\d\d")
ID_RE = re.compile(r"\b(?:PRD-)?[A-Z]{2,12}-\d{2,3}\b|\bPRD-[A-Z]{2,12}-[a-z0-9-]+\b")
META_RE = re.compile(r"^- \*\*(?P<key>[^:*]+):\*\*\s*(?P<value>.*)$", re.M)
LINK_RE = re.compile(r"\[[^\]]*\]\((?P<target>[^)#\s]+)(?:#[^)]*)?\)")
COMMENT_RE = re.compile(r"<!--.*?-->", re.S)
FENCE_RE = re.compile(r"^```.*?^```", re.S | re.M)
TASK_HEADING_RE = re.compile(
    r"^#{1,6}\s*(next steps?|todo|to do|backlog|timeline|schedule|estimates?|budget|phase \d+|stage \d+|status)\b",
    re.I | re.M,
)
HYGIENE = {
    "commit hash": re.compile(r"\b[0-9a-f]{7,40}\b"),
    "issue or PR number": re.compile(r"(?<![\w/])#\d{2,}\b"),
    "branch name": re.compile(r"\bwork/[\w./-]+"),
    "scratch path": re.compile(r"\.scratch/"),
    "host path": re.compile(r"(?<![\w.])/srv/"),
    "date": re.compile(r"\b20\d\d-\d\d-\d\d\b"),
}


class Checker:
    def __init__(self, root: Path, contract: dict):
        self.root = root
        self.c = contract
        self.findings: list[str] = []
        names = "|".join(re.escape(n) for n in self.attributed_names())
        self.quote_res = [
            # <name> said: "..."   /  the requester wrote "..."
            re.compile(rf"\b(?:{names})\b[^.\n]{{0,60}}?[\"“][^\"”\n]{{12,}}[\"”]", re.I),
            # "..." (<name>, 2026-11-29)  /  "..." - the approver
            re.compile(rf"[\"“][^\"”\n]{{12,}}[\"”]\s*[\(\-–—,]\s*(?:the\s+)?(?:{names})\b", re.I),
        ]
        self.names_re = re.compile(rf"\b(?:{names})\b", re.I)

    def attributed_names(self) -> list[str]:
        """Words that mark attributed speech: role words from the contract, the logins in CODEOWNERS, and any
        extra names from the KB_CHECKS_EXTRA_NAMES variable. No person's name is stored in the repository."""
        names = list(self.c["roleWords"])
        owners = self.root / self.c.get("codeowners", ".github/CODEOWNERS")
        if owners.exists():
            names += re.findall(r"@([\w-]+)(?![\w/-])", owners.read_text(encoding="utf-8"))
        names += [n.strip() for n in os.environ.get("KB_CHECKS_EXTRA_NAMES", "").split(",") if n.strip()]
        return sorted(set(names), key=len, reverse=True)

    # -- helpers ---------------------------------------------------------------------------------
    def fail(self, check: str, path: Path | str, line: int | None, message: str) -> None:
        where = f"{path}:{line}" if line else str(path)
        self.findings.append(f"{check}: {where}: {message}")

    def rel(self, path: Path) -> str:
        return path.relative_to(self.root).as_posix()

    def files(self, key: str) -> list[Path]:
        base = self.root / self.c[key]
        if not base.exists():
            return []
        if base.is_file():
            return [base]
        return sorted(
            p for p in base.rglob("*.md")
            if not p.name.startswith("_") and p.name != "README.md"
        )

    @staticmethod
    def body(text: str) -> str:
        """Text with comments and code fences blanked, line numbers preserved."""
        blank = lambda m: re.sub(r"[^\n]", " ", m.group(0))
        return FENCE_RE.sub(blank, COMMENT_RE.sub(blank, text))

    @staticmethod
    def meta(text: str) -> dict[str, str]:
        head = text.split("\n## ", 1)[0]
        return {m["key"].strip().lower(): m["value"].strip() for m in META_RE.finditer(COMMENT_RE.sub("", head))}

    @staticmethod
    def line_of(text: str, pos: int) -> int:
        return text.count("\n", 0, pos) + 1

    def in_history(self, rel: str) -> bool:
        return any(rel == h or rel.startswith(h.rstrip("/") + "/") for h in self.c["history"])

    # -- K1 + K2: decisions ----------------------------------------------------------------------
    def check_decisions(self) -> dict[str, dict[str, str]]:
        records: dict[str, dict[str, str]] = {}
        paths: dict[str, Path] = {}
        for path in self.files("decisions"):
            text = path.read_text(encoding="utf-8")
            meta = self.meta(text)
            rel = self.rel(path)
            title = re.match(r"# ([A-Z]{2,12}-\d{2,3}):", text)
            if not title:
                self.fail("decision-format", rel, 1, "first line must be '# <AREA>-<nn>: <title>'")
                continue
            rid = title.group(1)
            if rid in records:
                self.fail("decision-format", rel, 1, f"duplicate id {rid} (also {self.rel(paths[rid])})")
            records[rid], paths[rid] = meta, path
            status = meta.get("status", "").split()[0].lower() if meta.get("status") else ""
            if status not in STATUSES:
                self.fail("decision-status", rel, None, f"Status must be one of {sorted(STATUSES)}, found '{meta.get('status', '')}'")
            kind = meta.get("kind", "").lower()
            if kind == "approved decision":
                if not APPROVAL_RE.search(meta.get("approved", "")):
                    self.fail("decision-kind", rel, None, "an approved decision needs 'Approved by <approver> on <date>'")
                if meta.get("basis"):
                    self.fail("decision-kind", rel, None, "an approved decision carries no Basis line")
            elif kind == "agent decision":
                if not meta.get("basis"):
                    self.fail("decision-kind", rel, None, "an agent decision needs a Basis line")
                if meta.get("approved"):
                    self.fail("decision-kind", rel, None, "an agent decision must not carry an approval line")
            else:
                self.fail("decision-kind", rel, None, "Kind must be 'approved decision' or 'agent decision'")
            for key in ("supersedes", "superseded by"):
                if key not in meta:
                    self.fail("decision-format", rel, None, f"missing '{key.capitalize()}' line (write 'none')")
        for rid, meta in records.items():
            rel = self.rel(paths[rid])
            status = meta.get("status", "").lower()
            newer = set(ID_RE.findall(meta.get("superseded by", "")))
            older = set(ID_RE.findall(meta.get("supersedes", "")))
            partial = "in part" in meta.get("superseded by", "").lower()
            if status.startswith("superseded") and (not newer or partial):
                self.fail("supersede-links", rel, None, "status is superseded but no full 'Superseded by' record is named")
            if newer and not partial and not status.startswith("superseded"):
                self.fail("supersede-links", rel, None, "fully superseded by another record but status is not 'superseded'")
            for other in older:
                if other not in records:
                    self.fail("supersede-links", rel, None, f"Supersedes {other}, which does not exist")
                elif rid not in ID_RE.findall(records[other].get("superseded by", "")):
                    self.fail("supersede-links", rel, None, f"Supersedes {other}, but {other} does not say 'Superseded by: {rid}'")
            for other in newer:
                if other not in records:
                    self.fail("supersede-links", rel, None, f"Superseded by {other}, which does not exist")
                elif rid not in ID_RE.findall(records[other].get("supersedes", "")):
                    self.fail("supersede-links", rel, None, f"Superseded by {other}, but {other} does not say 'Supersedes: {rid}'")
        return records

    # -- K3: glossary ----------------------------------------------------------------------------
    def check_glossary(self) -> None:
        path = self.root / self.c["glossary"]
        if not path.exists():
            self.fail("glossary", self.c["glossary"], None, "glossary file is missing")
            return
        terms: dict[str, int] = {}
        retired: dict[str, str] = {}
        for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
            cells = [cell.strip() for cell in line.strip().strip("|").split("|")]
            if not line.lstrip().startswith("|") or len(cells) < 4 or set(cells[0]) <= {"-", ":", " "}:
                continue
            term = cells[0].strip("*` ").lower()
            if term in ("term", ""):
                continue
            if term in terms:
                self.fail("glossary", self.rel(path), number, f"'{term}' is defined twice (first at line {terms[term]})")
            terms[term] = number
            for word in re.split(r"[;,]", cells[-1]):
                word = word.strip("*`\" ").lower()
                if word and word not in ("-", "—", "none"):
                    retired[word] = term
        for word, term in retired.items():
            if word in terms:
                self.fail("glossary", self.rel(path), terms[word], f"'{word}' is both a term and a retired word for '{term}'")
        if not retired:
            return
        pattern = re.compile(r"(?<![\w-])(" + "|".join(re.escape(w) for w in sorted(retired, key=len, reverse=True)) + r")(?![\w-])", re.I)
        scan = self.files("map") + self.live_prds() + self.files("configuration") + self.entry_points()
        scan += [p for p in self.files("decisions") if not self.meta(p.read_text(encoding="utf-8")).get("status", "").lower().startswith(("superseded", "rejected"))]
        for doc in scan:
            text = self.body(doc.read_text(encoding="utf-8"))
            for match in pattern.finditer(text):
                word = match.group(1).lower()
                self.fail("glossary-terms", self.rel(doc), self.line_of(text, match.start()), f"'{match.group(1)}' is retired; use '{retired[word]}'")

    # -- K4: entry points ------------------------------------------------------------------------
    def entry_points(self) -> list[Path]:
        return [self.root / p for p in self.c["entryPoints"] if (self.root / p).exists()]

    def check_entry_points(self) -> None:
        for name in self.c["entryPoints"]:
            if not (self.root / name).exists():
                self.fail("entry-points", name, None, "entry point is missing")
        for doc in self.entry_points():
            text = self.body(doc.read_text(encoding="utf-8"))
            for match in LINK_RE.finditer(text):
                target = match["target"]
                if re.match(r"[a-z]+:", target):
                    continue
                line = self.line_of(text, match.start())
                resolved = (doc.parent / target).resolve()
                if not resolved.exists():
                    self.fail("entry-points", self.rel(doc), line, f"link target does not exist: {target}")
                    continue
                try:
                    rel = resolved.relative_to(self.root.resolve()).as_posix()
                except ValueError:
                    self.fail("entry-points", self.rel(doc), line, f"link leaves the repository: {target}")
                    continue
                if self.in_history(rel):
                    self.fail("entry-points", self.rel(doc), line, f"links to history: {rel}")
                elif resolved.is_file() and resolved.suffix == ".md":
                    target_text = resolved.read_text(encoding="utf-8")
                    status = self.meta(target_text).get("status", "").lower()
                    if status.startswith(("superseded", "rejected", "shipped")):
                        self.fail("entry-points", self.rel(doc), line, f"links to a {status.split()[0]} document: {rel}")
                    if re.search(r"^> \*\*(Frozen|Historical|Superseded)", target_text[:600], re.M):
                        self.fail("entry-points", self.rel(doc), line, f"links to a frozen or historical document: {rel}")

    # -- K5: PRD lifecycle -----------------------------------------------------------------------
    def live_prds(self) -> list[Path]:
        archive = (self.root / self.c["prdArchive"]).resolve()
        return [p for p in self.files("prd") if archive not in p.resolve().parents]

    def check_prds(self) -> None:
        archive = (self.root / self.c["prdArchive"]).resolve()
        for path in self.files("prd"):
            rel = self.rel(path)
            meta = self.meta(path.read_text(encoding="utf-8"))
            status = meta.get("status", "").split()[0].lower() if meta.get("status") else ""
            archived = archive in path.resolve().parents
            if archived:
                if status not in ("shipped", "rejected"):
                    self.fail("prd-lifecycle", rel, None, "an archived PRD must have status shipped or rejected")
                if status == "shipped":
                    pages = [t for t in re.findall(r"[\w./-]+\.md", meta.get("folded into", ""))]
                    if not pages:
                        self.fail("prd-lifecycle", rel, None, "a shipped PRD needs 'Folded into:' naming the map pages")
                    for page in pages:
                        if not (path.parent / page).resolve().exists() and not (self.root / page).exists():
                            self.fail("prd-lifecycle", rel, None, f"'Folded into' names a page that does not exist: {page}")
                continue
            if status not in PRD_LIVE:
                hint = " (fold it into the map and move it to the archive)" if status == "shipped" else ""
                self.fail("prd-lifecycle", rel, None, f"Status must be one of {sorted(PRD_LIVE)} here, found '{status}'{hint}")
            if status == "approved" and not APPROVAL_RE.search(meta.get("approved", "")):
                self.fail("decision-kind", rel, None, "an approved PRD needs 'Approved by <approver> on <date>'")
            if status in ("draft", "approved") and not meta.get("folds into"):
                self.fail("prd-lifecycle", rel, None, "missing 'Folds into' line")

    # -- K6: raw quotes --------------------------------------------------------------------------
    def check_quotes_in(self, label: str, text: str) -> None:
        clean = self.body(text)
        lines = clean.splitlines()
        for regex in self.quote_res:
            for match in regex.finditer(clean):
                self.fail("raw-quote", label, self.line_of(clean, match.start()), "quoted, attributed wording; record the approved wording instead")
        for number, line in enumerate(lines, 1):
            if line.lstrip().startswith(">") and len(line.split()) > 6:
                near = "\n".join(lines[max(0, number - 4): number + 3])
                if self.names_re.search(near):
                    self.fail("raw-quote", label, number, "block quote next to a person or role; record the approved wording instead")

    def check_quotes(self) -> None:
        docs = self.files("map") + self.files("decisions") + self.files("prd") + self.files("configuration") + self.files("glossary") + self.entry_points()
        for doc in docs:
            self.check_quotes_in(self.rel(doc), doc.read_text(encoding="utf-8"))

    # -- K7 + K8: no tasks, map hygiene ----------------------------------------------------------
    def check_map(self) -> None:
        for doc in self.files("map") + self.live_prds():
            text = self.body(doc.read_text(encoding="utf-8"))
            for match in TASK_HEADING_RE.finditer(text):
                self.fail("no-tasks", self.rel(doc), self.line_of(text, match.start()), f"heading '{match.group(1)}' is task or plan content; move it to an issue")
        for doc in self.files("map"):
            text = self.body(doc.read_text(encoding="utf-8"))
            for match in re.finditer(r"^\s*[-*] \[[ xX]\]", text, re.M):
                self.fail("no-tasks", self.rel(doc), self.line_of(text, match.start()), "checklist in the map")
            for name, regex in HYGIENE.items():
                for match in regex.finditer(text):
                    if name == "commit hash" and not (re.search(r"[a-f]", match.group(0)) and re.search(r"\d", match.group(0))):
                        continue
                    self.fail("map-hygiene", self.rel(doc), self.line_of(text, match.start()), f"{name} in the map body: {match.group(0)}")

    def run(self) -> list[str]:
        self.check_decisions()
        self.check_glossary()
        self.check_entry_points()
        self.check_prds()
        self.check_quotes()
        self.check_map()
        return self.findings


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", default=".")
    parser.add_argument("--contract", default="scripts/banneret/kb-contract.json")
    parser.add_argument("--text-file", help="check only this text (PR body, commit messages) for quoted, attributed wording")
    args = parser.parse_args()
    root = Path(args.root)
    try:
        contract = json.loads((root / args.contract).read_text(encoding="utf-8"))
        if contract.get("schemaVersion") != 2:
            raise ValueError("schemaVersion must be 2")
    except (OSError, ValueError) as error:
        print(f"kb_checks: cannot load contract: {error}", file=sys.stderr)
        return 2
    checker = Checker(root, contract)
    if args.text_file:
        checker.check_quotes_in(args.text_file, Path(args.text_file).read_text(encoding="utf-8"))
        findings = checker.findings
    else:
        findings = checker.run()
    for finding in findings:
        print(finding)
    print(f"kb_checks: {len(findings)} finding(s)")
    return 1 if findings else 0


if __name__ == "__main__":
    sys.exit(main())
