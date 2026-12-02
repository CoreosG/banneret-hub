---
name: hub-docs
description: Read and change Banneret Hub's product documents correctly. Use before planning a change to the Hub, when a change alters behaviour, and when writing a PRD, a decision or a glossary term in this repository.
---

# Hub documents

`docs/hub/` is the product's system map. It says what each part is, how it behaves and how it interacts, in
enough detail to rebuild the code. `docs/hub/INDEX.md` is the entry page. It holds the folder's own rules,
including the record format. Where a skill and `INDEX.md` differ, `INDEX.md` wins.

Also read `docs/banneret/agent-rules.md`: the fork's rules for contributors.

| Path under `docs/hub/` | Holds                                                 | Tense   |
| ---------------------- | ----------------------------------------------------- | ------- |
| `map/`                 | Current shipped and approved state                    | Present |
| `glossary.md`          | One meaning per term                                  | —       |
| `decisions/`           | Why, boundaries, rejected options                     | Past    |
| `prd/`                 | Approved or proposed changes that are not fully built | Future  |

The status line says whether a record or PRD is approved. The relay contract stays in `docs/banneret/relay-v1/`.
Tasks, plans, estimates and status are never written here. They are issues. If `docs/hub/` is not in your
checkout, say so; do not reconstruct it from memory.

## Reading

1. Read the map page for the area first, then the glossary entries for its terms.
2. Read the decisions the page links, for the reasons.
3. A PRD describes the future. Never treat it as current behaviour. One marked "Pending approval." is not yet
   approved.
4. A decision that a newer record replaces, and anything under an `archive/` folder, is history. Follow the link to
   the newer record.
5. Search with the glossary's retired words too; the same thing has had several names.
6. Cite `path:line`. Say "not found" and list your searches when the documents are silent. Code that differs
   from the map is a gap to report.

## Changing

- A behaviour change updates its map page in the same pull request. Otherwise the pull request says
  `No behaviour change: <reason>`.
- New behaviour starts from an approved PRD. When it ships, write its content into the map in the present tense
  and move the PRD to `prd/archive/` with a `Folded into:` line.
- Each decision and PRD carries one status line, in the form `INDEX.md` gives. When one decision replaces another,
  both link to each other in the same pull request. Never rewrite an approved decision's meaning.
- A new term goes into the glossary in the same pull request. A renamed term's old name goes into "Words to
  retire" and is replaced everywhere.
- For every setting or rule, say which kind it is, using "Kinds of rule" in `docs/hub/INDEX.md`. A mechanism holds
  no policy value. The shipped default template pack is enabled out of the box, and a company may replace it or
  switch any part off. A rule one company would choose is never written as product behaviour.
- Name capabilities, not products: "the task tracker", "the change request". Name the shipped default provider
  only in a page's defaults table.
- Community plugins are listed by reference. Do not document their internals here.
- These documents are public. No private host names, private paths, people's names or internal ticket codes.
- Plain words, short sentences. No dates, commit hashes or pull-request numbers in a map page.

## Long jobs

A job that must survive a service restart runs as its own user unit (Linux: `systemd-run --user --unit=<name> …`;
macOS: a launchd job), or as a tracked background task that can be resumed. tmux, nohup and background shells
started from a Hub thread run inside the service and die with it.

## Check

- [ ] The map describes the system after this change, or the pull request says no behaviour changed.
- [ ] A shipped PRD is folded and archived.
- [ ] Decisions touched have a status line and two-way links.
- [ ] New terms are in the glossary.
- [ ] I read the output of
      `python3 scripts/banneret/kb_checks.py --root . --contract scripts/banneret/kb-contract.json` for the pages I
      touched. It is report-only: parts of it expect a different record format from the one `INDEX.md` sets.
