---
name: kb-research
description: Find what is true about the product before you plan, answer, build or review. Use whenever you need a product rule, a behaviour, a term or a past decision. Gives the reading order (map, glossary, decisions, PRDs), how to search, which documents are history, and how to cite.
---

# Researching the knowledge base

The knowledge base answers one question: what is each part, how does it behave, and how does it interact with
the others. It is written so the code could be rebuilt from it. It holds no tasks.

Do this research before you plan. A plan built on a superseded record is the most expensive mistake here.

## 1. Find the knowledge base

The knowledge base is `docs/hub/`. `docs/hub/INDEX.md` is its entry page and holds its rules. Paths below are
relative to the repository root. If `docs/hub/` is not in your checkout, say so.

## 2. Read in this order

1. **Map** (`docs/hub/map/`). The current approved state. Start here and often stop here.
2. **Glossary** (`docs/hub/glossary.md`). Read the entry for every term in your question before you search for it.
3. **Decisions** (`docs/hub/decisions/`). Why the map is the way it is, its boundaries, and what was rejected. Read the
   ones the map page links.
4. **PRDs** (`docs/hub/prd/`). Changes that are not fully built; the status line says whether one is approved. A PRD
   describes the future, never the present.

The map wins over a decision when they differ on current behaviour, and you report the difference (step 7).
A PRD never overrides the map. Code that differs from the map is a gap to report, not a new rule.

## 3. Search by synonym

The same thing has had several names. A single search misses most of it.

1. Take the glossary entry's term and every word in its "Words to retire" column.
2. Search for all of them, in the map, decisions and PRDs:
   `rg -n -i "relay|central hub|hub server" docs/hub`
3. Search the decision index for the area code too (for example `TASK`, `CHAT`).
4. If the glossary has no entry, search for three or four plain synonyms, then propose the glossary entry in your
   report.

Stop when two different searches return nothing new.

## 4. Later approved decisions win

- When two records differ, the later approved decision wins.
- A record with status `superseded` or `rejected` is not a rule. Follow its "Superseded by" link and read that.
- A record superseded "in part" is still a rule for the rest. Read both.
- An agent decision never beats an approved decision, whatever its date.
- If you find two accepted records that contradict each other and neither is marked, do not pick one quietly.
  Say which is later, use that one, and report the pair (step 7).

## 5. What is history, not authority

Never cite these as the current rule. Use them only to explain how something came to be, and say so.

- Anything under `archive/` or `evidence/`.
- Any frozen backlog, stage plan, phase table or budget.
- Shipped PRDs in `prd/archive/`. Their content is in the map now.
- Any record with status `superseded` or `rejected`.
- Any document whose first lines say it is frozen or historical.
- Chat, hand-off files, scratch files, memory notes and old branches.

Tasks are not in the KB at all. For "what is being worked on" read the issue tracker, not the KB.

## 6. Cite everything

Every claim you report carries `path:line`, and the revision you read:

> Leases expire after the heartbeat stops for the configured time (`docs/hub/map/tasks-and-leases.md:88`, at commit
> `1a2b3c4`).

- Cite the line, not the file.
- Cite the map for behaviour and a decision for a reason.
- Say "not found" when you searched and found nothing, and list the searches. Never fill a gap from memory or
  from what seems sensible.
- Mark a claim you took from code instead of the KB as "from code, not in the map".

## 7. Report what you found wrong

Research finds defects. Put them at the end of your answer, one line each:

- a map gap (behaviour in code or in an accepted decision that the map lacks);
- a contradiction between two accepted records;
- a record that is plainly superseded but not marked;
- an entry point that links to history;
- a term used with two meanings.

Do not fix them inside a research task. The `kb-update` skill says how they get fixed.

## 8. When the question is what was decided

Read the map and decisions first; an approved decision is already there in approved wording. If it is not, it is
not approved yet. While the company has a single approver, merging after CI passes is the approval. Review-based
approval applies once there are other contributors. Review gating, if a company wants it, belongs in its own
repository or GitHub branch protection. Never report that something was decided from a hand-off or a memory note alone.

## Check before you finish

- [ ] I read the map page and the glossary entries before anything else.
- [ ] I searched with the retired words too.
- [ ] Nothing I cite is history, a PRD presented as current, or a superseded record.
- [ ] Every claim has `path:line` and a revision.
- [ ] Gaps and contradictions are listed.
