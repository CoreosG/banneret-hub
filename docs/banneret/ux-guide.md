# Banneret Hub UX guide

Where things go on a Hub screen. Each rule can be checked against one screenshot, and a design review cites it
by number. The references are T3 Code's own screens: where a rule leaves room, do what that screen does.

## Look

**R1. Keep T3 Code's look.** Use its components, colours, type and spacing. This guide covers placement and
structure only. The component and style rules are in [Web UI](../internals/10_web-ui.md).

Reference: the thread screen.

![The T3 Code thread screen: a sidebar of threads, a one-line thread header, a centred conversation and the composer](../../apps/marketing/src/assets/app-desktop.webp)

## Placement

**R2. Each thing has one home.**

| Thing                                                                 | Where it goes                                                 |
| --------------------------------------------------------------------- | ------------------------------------------------------------- |
| Navigation and pinned items                                           | Sidebar. No settings, filters or browse lists there.          |
| Page title, an optional one-line summary, at most two primary actions | Page header. Search does not count.                           |
| Other page actions                                                    | One ⋯ menu in the header                                      |
| Settings                                                              | Settings, never a page header or page body                    |
| Controls for one thread                                               | The thread header's existing menu, never a new row of buttons |
| Actions on one item                                                   | The item's row or its menu, not a page toolbar                |

Reference: on the thread screen above, the sidebar holds search and threads, and the header holds the project,
the title and a few view toggles. Settings are a screen of their own:

![T3 Code Settings: grouped navigation beside one page of setting rows](../user/images/provider-instance-card.webp)

## One control, one place

**R3. A control appears once per screen.** The same action reached from two places on one screen is a finding.

Reference: the thread screen has one Search, one new-thread button and one send button.

## Density

**R4. Show only what the data needs.**

- At most one primary (filled) button per region.
- No filters until there are 5 or more people, or 20 or more items in a list.
- An empty section collapses to one quiet line (the kit's `QuietLine`).

Reference: the thread screen has one filled button, and its Working and Settled groups fold to one line each.

## Scaling

**R5. Every window size works.**

- Reading content has a maximum width and is centred (1200 px for a Hub page).
- A canvas or map fits its container on first draw and on resize. It is never drawn at a fixed size in a corner
  of a large page.
- The window never scrolls; panels scroll inside.
- Check each screen at the six sizes of the viewport matrix: 900×700, 1920×1080, 1920×1080 at scale 2,
  2560×1080, 3440×1440 and 3840×2160. A screen that lays out differently below 768 px is also checked at
  700×700. See [Layout tests](maintaining.md#layout-tests).

Reference: the conversation and composer on the thread screen share one centred column.

## Empty states

**R6. One sentence and one action.** The sentence says what is missing; the action fixes it. Never a zero count
as the whole message ("0 desks") and never a blank panel.

Reference: the empty right panel says what to do and lists the ways to do it.

![The T3 Code right panel with nothing open: the line "Open a surface" above the list of surfaces](../user/images/right-panel.webp)

## Copy

**R7. Plain words.** No internal ids, raw source names, enum values, branch names standing in for titles or
kind tokens. Use the [glossary](../hub/glossary.md)'s words.

Reference: Settings names its pages for what people do ("Sharing & access", "Diffs & pull requests") and gives
a setting one short line of explanation.

## Large change

**R8. A large change starts with mockups.** A change is large when it adds a page, dialog or panel, adds a
region to a page, or changes what a page header, sidebar or primary view holds. A fix that keeps a screen's
layout is not large. The [mockup-first rule](../../CONTRIBUTING.md#mockups-first-in-banneret-hub) says who
approves.

Reference: a surface like the right panel above would be a large change.

## Design review

Before merge, a review checks the change and its layout screenshots against R2–R7 and reports each failure with
its rule number. A clutter finding (R2–R4) blocks the merge. Other findings are advice.
