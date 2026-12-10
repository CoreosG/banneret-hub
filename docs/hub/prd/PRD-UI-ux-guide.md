# PRD-UI: The Hub UX guide, the hub-ux skill, mockups first and design review

## Status

Approved PRD · 2026-12-01. Partly built: the guide, the skill and the contributor rules ship. No CI check enforces
the mockup approval or the design review.

## Current behaviour (the known gap)

- The fork documents component and styling rules [docs/internals/10_web-ui.md:3-77], a UI kit with a type scale,
  spacing steps and a 1200 px page width [apps/web/src/banneret/ui/tokens.ts:20-56]
  [apps/web/src/banneret/ui/tokens.css:131-133], and the six-size layout tests [docs/banneret/maintaining.md:17-45].
- [The UX guide](../../banneret/ux-guide.md) holds R1–R8, and the `hub-ux` skill links it
  [.agents/skills/hub-ux/SKILL.md]. `CONTRIBUTING.md` and `docs/banneret/maintaining.md` state the mockup-first rule
  and the design review.
- Screens built without such rules show these problems: duplicated controls (the Team meeting link twice
  [apps/web/src/banneret/offices/OfficeViews.tsx:412-423, 260-263]), filters on tiny data (the Needs filters
  [apps/web/src/banneret/NeedsPage.tsx:101-114]; Team filters for one person), fixed-size art in a corner (the
  office at 100 % [apps/web/src/banneret/offices/office/TeamOffice.tsx:418]), raw ids in copy, and a row of thread controls in the orchestrator header.
- Layout screenshots are produced in CI; no CI check requires a mockup or a design review.
- Citations in this section are at fork `3435387e59`.

## Requirements

Each rule is written so a reviewer can check one screenshot against it.

**The guide** (`docs/banneret/ux-guide.md`, built from T3 Code's own screens; each rule names a T3 screen as its
reference)

- **R1. Look.** Keep T3 Code's components, colours, type and spacing. The guide changes placement and structure,
  not the look. It cites `docs/internals/10_web-ui.md` for components and styles.
- **R2. Placement map.**
  - The sidebar holds navigation and pinned items only. It holds no settings, filters or browse lists.
  - A page header holds the title, an optional one-line summary, and at most two primary actions; Search is not
    counted. Other actions go in one "⋯" menu.
  - Settings live in Settings, never in a page header or page body.
  - Per-thread controls go in the thread header's existing menu, not in a new row of buttons.
  - Per-item actions sit on the item's row or in its menu, not in a page toolbar.
- **R3. One control, one place.** A control appears once per screen. The same action reached from two places on
  one screen is a finding.
- **R4. Density.**
  - At most one primary (filled) button per region.
  - No filters until the data needs them: 5 or more people, or 20 or more items in a list.
  - An empty section collapses to one quiet line (the kit's `QuietLine`).
- **R5. Scaling.**
  - Reading content has a maximum width and is centred (today 1200 px).
  - A canvas or map fits its container on first draw and on resize; it is never drawn at a fixed size in a
    corner of a large page.
  - The window never scrolls; panels scroll inside.
  - Every screen is checked at the six sizes of the viewport matrix, and below the tabs breakpoint where it applies.
- **R6. Empty states.** One sentence that says what is missing, plus one action that fixes it. Never a zero
  count as the whole message ("0 desks") and never a blank panel.
- **R7. Copy.** Plain words. No internal ids, raw source names, enum values, branch names standing in for titles,
  or kind tokens in the UI. Use the glossary's words.
- **R8. Large change.** The guide defines it: a new page, dialog or panel; a new region on an existing page; or a
  change to what a page header, sidebar or primary view holds.

**The skill**

- **R9.** `.agents/skills/hub-ux/SKILL.md` in the fork: a builder touching `apps/web` loads it first. It points at
  the guide and holds the short checklist of R2–R7. A company may ship its own copy as a company default skill.

**Mockups first** ([UI-03](../decisions/UI-03-mockup-first-six-sizes.md))

- **R10.** A new screen or a large change starts with mockups at the six viewport sizes. An approver (anyone who
  can approve pull requests on the repository) approves them before code.
  `CONTRIBUTING.md` and `docs/banneret/maintaining.md` state this as a contributor rule.

**Design review**

- **R11.** Before merge, a design review checks the change and its six layout screenshots against the guide (the
  R2–R7 checklist) and reports each failure with the rule number. A clutter finding (R2–R4) is blocking: the pull
  request does not merge until it is fixed. Other design findings are advice.

## Acceptance criteria

1. `docs/banneret/ux-guide.md` exists with sections Look, Placement, One control one place, Density, Scaling,
   Empty states, Copy, Large change; each rule has a T3 reference screenshot.
2. `.agents/skills/hub-ux/SKILL.md` exists, links the guide, and lists the checklist.
3. `CONTRIBUTING.md` and `docs/banneret/maintaining.md` state the mockup-first rule and the design review.
4. Applying the checklist to today's Team, Today, Needs you and orchestrator header screenshots yields at least the
   gaps listed under Current behaviour, each tagged with its rule.
5. A PR adding a page without mockup approval is refused under the contributor rule.
6. A design review comment lists each failed rule by number.
7. A pull request with an open clutter finding (R2–R4) does not merge.

## Mechanism vs default

- This is a contributor rule for the fork, not a product setting. A company using the Hub may adopt the skill for its
  own builders.

## Out of scope

- A new visual identity.
- The redesigns themselves: [PRD-UI-team-and-office-redesign](PRD-UI-team-and-office-redesign.md),
  [Today](../map/today-and-needs-you.md), [orchestrator thread header](PRD-ORCH-thread-header.md),
  workspace tabs ([map/ui-layout.md](../map/ui-layout.md)),
  [the pinned sidebar and Chats screen](../map/chat.md), the roles editor
  (CHAT), orchestrator onboarding ([PRD-ORCH-onboarding](PRD-ORCH-onboarding.md)).

## Settled points

- Agent decision, pending review: 700 × 700 is a size a screen adds to its layout test when it lays out
  differently below 768 px. The six default sizes stay, so the other layout cases are unchanged.
- Agent decision, pending review: the guide's references are T3 screenshots already in the repository, so several
  rules share one.

## Open points

- **Approver for outside contributors.** Who holds approval rights on the repository, and so may approve mockups, is set by the project.

## Folds into

[map/ui-layout.md](../map/ui-layout.md) "Layout rules the fork enforces today".

## Sources

[docs/internals/10_web-ui.md:1-77] [docs/banneret/maintaining.md:17-45]
[apps/web/src/banneret/test/viewports.ts:21-29]
