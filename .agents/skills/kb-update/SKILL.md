---
name: kb-update
description: Change the knowledge base correctly. Use when a change alters behaviour, when you write or close a PRD, record a decision, or add or change a glossary term. Covers same-PR map updates, the PRD lifecycle, the decision record format, glossary rules, the mechanism versus configuration split, and what never goes in the knowledge base.
---

# Updating the knowledge base

The knowledge base is `docs/hub/`. `docs/hub/INDEX.md` holds the folder's own rules and record format; where this
skill and `INDEX.md` differ, `INDEX.md` wins. It has four kinds of document. Each has one job. Most KB damage comes
from writing the right thing in the wrong kind.

| Kind          | Job                                                                               | Tense   |
| ------------- | --------------------------------------------------------------------------------- | ------- |
| `map/`        | What each part is, how it behaves, how it interacts. Current approved state only. | Present |
| `decisions/`  | Why. Boundaries. Rejected options.                                                | Past    |
| `prd/`        | Requirements and acceptance criteria for changes that are not fully built.        | Future  |
| `glossary.md` | One meaning per term.                                                             | —       |

**Never in the KB:** tasks, backlogs, stage or phase plans, budgets, schedules, estimates, "next steps", progress
reports, session notes. Those go to the issue tracker and may link to a PRD.

Read `kb-research` first. You cannot update what you have not found.

## 1. A behaviour change updates the map in the same PR

If your change alters what a part does (a state, a rule, a limit, an error, a contract, an event, a stored
field, a default), the map page changes with it.

- The code and the map page change in one PR. Write `Map: docs/hub/map/<page>.md` in the PR description.
- A change to the relay contract in `docs/banneret/relay-v1/` counts as a map change.
- **No behaviour change:** write `No behaviour change: <reason>` in the PR. Refactors, tests, build files and
  copy fixes qualify. CI looks for the map change or this line.

Write the map in the present tense, as if it had always been this way. No "now", "new", "changed in", dates or
PR numbers in the body. History belongs to Git and to decisions.

A map page must let a reader rebuild the part: states and transitions, timers and limits with their values,
error codes, permission keys, endpoints, events, stored fields, configuration keys and defaults. Put values in
tables. Follow the shape of the pages already in the map.

## 2. The PRD lifecycle

```
Pending approval  →  Approved  →  shipped  →  folded into the map  →  archived
```

| State               | Means                                                                                                                                              | Who moves it                                         |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| Pending approval    | Written, not yet approved. Its status line also says `Not built.` or `Partly built.`                                                               | The writer                                           |
| Approved            | The wording is approved under the approval rule in section 3. Builders start new behaviour from approved PRDs.                                     | As the approval rule says                            |
| Shipped             | Every acceptance criterion passes on the main branch.                                                                                              | Whoever merges the last part, with the evidence link |
| Folded and archived | The behaviour is written into the map, in the present tense, and the file moves to `prd/archive/` with a `Folded into:` line naming the map pages. | The PR that ships the last part, or the next one     |

Rules:

- No code for new behaviour without an approved PRD. A new idea or a change of mind becomes a PRD change first.
- A PRD holds requirements (numbered) and acceptance criteria (numbered, observable, testable). It holds no
  tasks, phases, estimates or order of work.
- A PRD names the map pages it folds into.
- A shipped PRD must not stay in `prd/`. If only part shipped, fold that part, and cut it from the PRD.
- An archived PRD is history. Nobody cites it as a rule.

## 3. Decision records

Decision records are few. Write one only for an approved decision or a hard-to-reverse one. Any other agent choice
is a one-line row with its reason in the PRD's open points. A single choice inside a record that is the writer's
own is marked `(agent decision, pending approval)`. The map must be understandable without any record.

```markdown
# <AREA>-<nn>: <title in plain words>

**Status:** Pending approval.

## Context

## Decision

## Boundaries

## Rejected options and why

## Sources
```

Rules:

- **One status line.** `Pending approval.` until approved. Then a decision reads `Approved decision · <date>` and a
  PRD reads `Approved PRD · <date>`. A PRD has the line under `## Status` and adds its build state, for example
  `Approved PRD · <date>. Not built.`
- **Approval rule.** While the company has a single approver, merging after CI passes is the approval. Review-based
  approval applies once there are other contributors. Review gating, if a company wants it, belongs in its own
  repository or GitHub branch protection. Never report wording as approved before this rule is met.
- **Supersede links go both ways.** When B replaces A, the same PR says so in both records. For a partial
  replacement, name the part.
- **Never rewrite an approved decision's meaning.** Write a new record that replaces the old one. Fixing a typo or
  a broken link is fine.
- **No raw messages** in any record, PR text or commit message. The record holds the improved, fact-checked
  wording. It may add where it was decided, without quoting.
- The file is named `<AREA>-<nn>-<short-slug>.md`. Check open pull requests too before you take the next number.

## 4. Glossary

- One glossary per knowledge base. One meaning per term.
- A term's definition comes from what ships (code, screen text, contract), not from an old plan.
- Each entry: term, definition in one or two sentences, where the product defines or shows it, and the words to
  retire.
- Use a new term in the map only after it is in the glossary, in the same PR.
- When you rename a thing, add the old name to "Words to retire" and replace it across the map, PRDs and entry
  points in that PR. The structure check reports retired words outside the glossary, the archive and replaced records.

## 5. Mechanism, default or configuration

When the product is one that other companies install and configure, decide which of these each fact is before
you write it.

| It is…                                | Example                                                    | Goes in                                                       |
| ------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------- |
| A product mechanism                   | "A lease has a holder, an expiry and a release reason."    | The map                                                       |
| A shipped default or example template | "The example Reviewer template caps review at two rounds." | The map page's defaults table, marked as a default            |
| One company's own choice              | "We give the approve permission to two roles."             | That company's configuration records, never the product's map |

Tests:

- Would every installation have to live with it? Then it is a mechanism or a default.
- Does it name a person, a role, a repository, a host, a model or a number that one company chose? Then it is
  configuration.
- If you find a company's choice hard-coded in the product, record it as a gap; do not document it as a rule.
- Name capabilities, not products: "the task tracker", "the change request". Name a shipped default provider only
  in the defaults table.

## 6. Recording a decision that needs approval

When your change records something a requester asked for or an approver decided:

1. Rewrite it as clear, improved wording. Never copy the message.
2. Fact-check it against the map, the decisions and the code. Say in the PR what you checked, and whether the idea
   or its opposite was ruled out before.
3. Put the exact wording in the pull request. While the company has a single approver, merging after CI passes is
   the approval. Review-based approval applies once there are other contributors. Review
   gating, if a company wants it, belongs in its own repository or GitHub branch protection.

Until then the wording is not approved.

## 7. Writing rules

- Plain words. One rule per sentence. Lists for steps and for three or more conditions.
- No internal ticket codes, commit hashes, PR numbers, branch names, dates or scratch paths in the map body.
- Describe the thing, not the work that produced it.
- No pre-launch backwards compatibility: when a rule is replaced, delete the old text. Do not keep it "for
  reference"; a superseded decision already holds the history.

## 8. Mark, do not delete, what is superseded

- A decision that no longer holds says so in its status line and links the record that replaces it. It stays in
  place.
- A document that is frozen gets a first line saying so, and leaves every entry point.
- Entry points (`AGENTS.md`, `docs/banneret/agent-rules.md`, `docs/hub/INDEX.md`) link only to live documents. If you supersede or
  archive a document, remove it from the entry points in the same PR.

## Check before you open the PR

- [ ] The map says what the system does after this change, in the present tense.
- [ ] Or the PR says `No behaviour change: <reason>`.
- [ ] Any shipped PRD is folded and archived.
- [ ] Every new or changed decision has a status line and two-way supersede links.
- [ ] Approved records carry `Approved decision · <date>` or `Approved PRD · <date>`, and no quotation.
- [ ] New terms are in the glossary; retired words are gone.
- [ ] Mechanisms and defaults are in the map; one company's choices are in its configuration records.
- [ ] No tasks, plans or status text were added.
- [ ] I read the output of the structure check for the pages I touched (the command is in `hub-docs`).
