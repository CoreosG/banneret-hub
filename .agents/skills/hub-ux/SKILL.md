---
name: hub-ux
description: Lay out Banneret Hub screens so they are not cluttered, scale to every window size and put things where people expect. Load before you plan, build or review any change under apps/web, any new screen, panel, header, sidebar item, empty state or user-visible text. Covers placement, density, scaling, empty states, copy, mockups at six sizes before code, and the design review before merge.
---

# Hub UX

The Hub keeps T3 Code's visual identity: its components, colours, type and spacing. Do not invent a new look.

The problem this skill fixes is layout: screens built by agents come out cluttered, break at other window sizes
and put controls in random places. Every rule below is about placement and information, not style.

This skill is the short checklist. The full rules, numbered and with reference screenshots of T3's own screens,
are in the [UX guide](../../../docs/banneret/ux-guide.md): read the section for the area you touch. The component
and style rules are in `docs/internals/10_web-ui.md`. Where this skill and `docs/hub/` differ, `docs/hub/` wins.

## Before any code

1. **Find the T3 pattern.** Open the closest existing T3 screen and copy its structure. If T3 already solves it,
   use T3's component and placement.
2. **New screen or big change: mockup first.** Draw it at all six sizes and get it approved before code. A big
   change is a new page, a new region on a page, a new header or sidebar section, or a changed navigation path.
   Small fixes inside an existing layout need no mockup, but still need the checklist.
3. **Say where each thing goes and why,** using the placement map. If you cannot place a control with the map,
   that is a design question to raise, not a reason to add a new row of buttons.

## Placement map

| Thing                                                  | Where it goes                                               |
| ------------------------------------------------------ | ----------------------------------------------------------- |
| Navigation and items the person pinned                 | Sidebar. Nothing else goes in the sidebar.                  |
| Lists the person can browse (all channels, all people) | Their own screen, never the sidebar                         |
| Page title and at most 2 primary actions               | Page header                                                 |
| Secondary actions                                      | A ⋯ menu in the header                                      |
| Settings of any kind                                   | Settings. Never a page header.                              |
| Controls for one thread                                | That thread's existing header menu. Never a new button row. |
| Status of the thing on screen                          | Next to the thing, not in a separate strip                  |

## Density

- At most 1 primary button per region.
- No control appears twice on a screen.
- No filters, search or sort until there is enough data to need them (about 5 or more people, 20 or more items).
- An empty section collapses to one quiet line. It does not keep its frame, heading and toolbar.
- If a row of controls needs more than one line at 900 px wide, it has too many controls. Move the rest to the
  ⋯ menu.

## Scaling

- Text content has a maximum width and is centred in wide windows. Follow the guide's values.
- A canvas (office, map, board) fills its container and fits its content to it. Never draw fixed-size art in the
  corner of a large page.
- Panels scroll inside themselves. The page itself does not scroll.
- Check every screen at the six sizes:

  | Width × height | Scale |
  | -------------- | ----- |
  | 900 × 700      | 1     |
  | 1920 × 1080    | 1     |
  | 2560 × 1080    | 1     |
  | 3440 × 1440    | 1     |
  | 3840 × 2160    | 1     |
  | 1920 × 1080    | 2     |

- A screen that lays out differently below 768 px is also checked at 700 × 700.
- A layout test uses `forEachViewport` (see `docs/banneret/maintaining.md`, "Layout tests"). Capture the
  screenshots with the layout-shot run, not in a parallel browser run.

## Empty states

- One sentence and one action.
- Never a count of zero ("0 desks"), a blank panel or an empty table with headers.
- The sentence says what will appear here and the action starts it.

## Copy

- Plain words a new user understands.
- No internal ids, ticket codes, raw source names, enum values or file paths on screen.
- Use the glossary's term for each thing, the same one everywhere.
- Screens are English-only plain strings.

## In the PR

- Before and after screenshots of every changed screen at the six sizes, including the empty state and a full
  state.
- A new screen or big change also gets a visual pass by the Mac tester, asked for through the PC orchestrator,
  before merge.
- Agent decision, pending approval: the two rules above (before and after at six sizes; the Mac tester's pass).
- For a mockup-first change: a link to the approved mockup, and a note of anything that differs from it.
- One line per placement choice that is not obvious from the map.

## Design review before merge

A reviewer who did not build the change checks the PR screenshots against this checklist. The review covers
placement, density, scaling, empty states and copy.

- Clutter (placement, one control in one place, density) is a blocking finding. Every other finding, including
  scaling and empty states, is advice: file it.
- One review round. The builder fixes blocking findings; the reviewer confirms them from new screenshots.

## Checklist

- [ ] I started from a T3 pattern and kept T3's components and spacing.
- [ ] A new screen or big change has an approved mockup at the six sizes.
- [ ] Every control is where the placement map puts it.
- [ ] One primary button per region; nothing duplicated; no filters without data.
- [ ] Wide windows: content is capped and centred; canvases fill and fit.
- [ ] The page does not scroll; panels do.
- [ ] Empty states: one sentence, one action.
- [ ] No ids, codes or raw names on screen; glossary terms throughout.
- [ ] Before and after screenshots at the six sizes are in the PR.
- [ ] A new screen or big change had the Mac tester's visual pass.
