---
name: audit-and-verify
description: Run or check an audit whose findings other people will act on. Use when asked to audit documents or code for consistency, drift, hard-coded policy, provider assumptions or missing knowledge; when verifying another agent's findings; or for a routine consistency audit. Covers scope and coverage tables, the self-check on every finding, independent adversarial verification, the rebuildability test, how audits run and where reports go.
---

# Audit and verify

An audit is worth doing only if its findings are true and its coverage is known. An unverified finding list
sends builders to fix things that are not broken.

Use this skill when an audit is the work that was asked for. Do not start an audit as a way to feel sure about a
change; a focused check or CI is the tool for that.

## 1. Fix the scope and the revisions first

Write at the top of the report:

- the question the audit answers, in one sentence;
- the exact revision of every repository read;
- what is in scope, as a list of files or folders;
- what is out of scope, and why.

Audit a fixed snapshot (a commit, or a copy outside the repository), never a moving checkout.

## 2. Coverage table, to 100%

List every file in scope with how it was read.

| File                   | Lines |        Read | How                                                     |
| ---------------------- | ----: | ----------: | ------------------------------------------------------- |
| `docs/hub/map/chat.md` |   412 |  412 (100%) | in full, three sequential chunks                        |
| `openapi.yaml`         | 5,300 | 1,900 (36%) | schemas in full; example payloads pattern-searched only |

Rules:

- "Read" means read line by line. A keyword search is `scanned`, and it is not coverage.
- Any row under 100% is listed again under "Not covered", with the reason.
- An audit is finished when the table is at 100%, or when the report says plainly which rows are not and that a
  further pass is needed. Run more passes, with more agents, until it is.
- Split large files into sequential chunks and give each chunk to one reader. Do not let one reader skim 4,000
  lines.

## 3. Findings: one format, with a self-check

```markdown
### <ID>. <what is wrong, in plain words> — blocker | should-fix | minor

- **Where:** path:line (every place)
- **What:** the fact, with the quoted line
- **Against:** the rule, record or principle it breaks (path:line)
- **Self-check:** how I tried to disprove this, and what I found
- **Fix:** the smallest change that resolves it
- **Needs a person:** no | the decision it needs
```

The self-check is mandatory. Before you write a finding, try to prove it wrong:

- open the cited lines again and read ten lines either side;
- search for a setting, a later record or a superseding decision that already resolves it;
- check whether the thing is a mechanism with a configurable value, not hard-coded policy;
- check whether an earlier audit already reported it.

Write what you searched for and what came back. A finding with no self-check is not accepted.

Never report "probably" findings as findings. Put what you could not settle under "Not checked".

## 4. Independent adversarial verification

Every audit report is verified by different agents before anyone acts on it.

- The verifier gets the report and the sources. It does not get the auditor's reasoning, the orchestrator's
  opinion or a wanted verdict.
- Its job is to disprove each finding by opening the cited evidence.
- Each finding gets one verdict:

  | Verdict             | Means                                                                        |
  | ------------------- | ---------------------------------------------------------------------------- |
  | CONFIRMED           | True as written                                                              |
  | PARTIAL             | True in part; the verifier writes the corrected scope, evidence and severity |
  | FALSE-POSITIVE      | Not true; dropped, with the reason                                           |
  | DUPLICATE-OF `<id>` | Same lines already reported; a finding that adds new lines is CONFIRMED      |

- The verifier lists what it did not open under "Not checked". A finding nobody verified is marked
  "not verified", not confirmed.
- The verifier may raise new findings. They get their own ids and their own self-checks.
- The verdicts are authoritative. The merged list drops false positives, folds duplicates and carries the
  corrected text of partial findings.

You never verify your own findings. The self-check and the independent verification are both required; one does
not replace the other.

## 5. The rebuildability test (only when asked for)

Not part of routine audits. For a map page, test whether the code could be rebuilt from it.

1. Give an agent the map page, its glossary terms and the linked decisions. Do not give it the code.
2. It writes what it would build: states, transitions, limits, errors, contracts, events, stored fields.
3. A second agent diffs that against the code.
4. Each difference is a finding: a map gap (the code has it, the map does not), a code gap (the map promises it,
   the code lacks it) or an ambiguity (the map allowed two readings).

## 6. Standard audit questions

Pick the ones in scope; do not run all of them by reflex.

- **Consistency:** two accepted records that contradict; a superseded record not marked; an entry point linking to
  history; a term with two meanings.
- **Map against code:** per area, when asked for.
- **Product principles:** code or documents that break a principle listed in `docs/banneret/agent-rules.md`.
- **Instructions drift:** entry points, skills, hooks and templates that disagree with the map or with each other.
- **Approval records:** a record marked as approved without an approval line; quoted, attributed wording.

## 7. How audits run

- Readers and verifiers are read-only. They edit nothing, commit nothing and message no one.
- Bound the fan-out to the machine's free capacity. Check memory and disk before starting.

## 8. Reports

- Audit reports: `AUDIT-<topic>-<date>.md`, outside the repository.
- Verification reports: `VERIFY-<topic>.md` beside them.
- The merged list: `AUDIT-MERGED-VERIFIED-<date>.md`, with totals (raw, dropped, folded, final) per audit.
- Reports are working files, not knowledge, and are never committed. What they change is recorded through
  `kb-update`: a map fix, a superseded mark, a PRD, or an issue for a code gap.
- Report plainly: counts by severity, what is not covered, what is not verified, and which findings need a person to decide.

## Check before you hand over

- [ ] Revisions and scope are at the top.
- [ ] The coverage table is at 100%, or the gaps are named.
- [ ] Every finding has `path:line` evidence and a self-check.
- [ ] Independent verifiers gave a verdict on every finding, or it is marked "not verified".
- [ ] False positives are dropped; duplicates are folded.
- [ ] Nothing was edited, committed or pushed by the audit.
