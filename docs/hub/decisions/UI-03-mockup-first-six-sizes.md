# UI-03: Mockups at six window sizes before a new screen

**Status:** Approved decision · 2026-12-01

## Context

Screens built straight in code came out cluttered, did not scale to large or small windows, and put controls in
arbitrary places. The fork already tests layout at six window sizes, but only after the code exists.

## Decision

- A new screen, or a large change to an existing one, starts with a mockup at the six sizes of the viewport matrix.
- The mockup is approved by an approver (anyone who can approve pull requests on the repository) before code is
  written.
- The pull request shows the six layout screenshots. Before merge, a design review checks the change against the
  UX guide. A clutter finding is blocking: the pull request does not merge until it is fixed. This design-review
  rule stands beside the general review rule, where review is advisory and only a safety finding holds a merge.
- The six sizes are the matrix in `apps/web/src/banneret/test/viewports.ts`: 900×700, 1920×1080, 1920×1080 at
  scale 2, 2560×1080, 3440×1440, 3840×2160.

## Boundaries

- A small fix that keeps a screen's layout (copy, a bug, one control in an existing menu) needs no mockup.
- The rule governs contributions to the fork. A company using the Hub has no such rule unless it adopts one.
- What "large change" means is defined in the UX guide ([PRD-UI-ux-guide](../prd/PRD-UI-ux-guide.md)).

## Rejected options and why

- **Four sizes:** drops either the 4K-at-200 % case (device scale 2, where blurry assets and hairlines show) or one
  of the two ultrawides (2560 × 1080 and 3440 × 1440 differ in height and break different layouts); the matrix
  already runs all six.
- **Clutter as advice only:** cluttered screens are the problem this rule exists to stop; an advisory finding lets
  them merge.
- **Review after build only:** the shipped screenshots step catches problems after the work is done.

## Sources

[docs/banneret/maintaining.md:17-45] [apps/web/src/banneret/test/viewports.ts:21-29]
