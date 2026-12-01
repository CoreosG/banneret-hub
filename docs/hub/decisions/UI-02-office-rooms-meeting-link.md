# UI-02: A drawn office with a simple view, rooms from boards, a meeting link and no calls

**Status:** Approved decision · 2026-12-01

## Context

Team shows people, their agents and their claims. The fork ships three views (Floor, List, Office). The office
needed a rule for what a room is, how people meet, and how far the drawing goes.

## Decision

- Team keeps a drawn, game-like office (isometric rooms, people at desks, agents as small robots) as one view.
- A plain text view sits beside it, one toggle away, and works with a screen reader. It is the simple option.
- Buttons on the drawn office show things there: a person opens their side panel (status, agents, tasks, Message,
  Wake).
- Each person's character grows bigger the more of their agents work at the same time.
- A room is one board. A person's desk is in a room where the person holds a claim or runs an agent.
- The Hub has no audio or video calls. An office or a room can carry one meeting link to whatever outside meeting
  tool the company uses, opened in the system browser.
- The four office features (presence, status, sharing, meeting links) are relay settings. They are off on a new
  relay, including one started from the configuration the fork ships. A company turns each on in its relay
  configuration. Health is opt-in in the same way ([RELAY-05](RELAY-05-opt-in-features-safety-on.md)). Sharing a
  person's connected machines is that person's choice. (Not built: the relay always sends
  all four; see [PRD-UI-team-and-office-redesign](../prd/PRD-UI-team-and-office-redesign.md) R10.)
- The Hub shows no leaderboard, ranking or score of people.

## Boundaries

- The layout of the page (default view, auto-fit, person size by agent count, side panel) is in
  [PRD-UI-team-and-office-redesign](../prd/PRD-UI-team-and-office-redesign.md).
- Presence rules are in [UI-01](UI-01-no-human-activity-tracking.md).
- Who may edit a meeting link is a permission (`relay.admin` today), not a role name.

## Rejected options and why

- **Calls inside the app:** companies already use a meeting tool; a link is enough and costs nothing to keep.
- **Text-only Team:** the drawn office stays; it is a product choice, with the simple view for people who prefer it.
- **A room per repository:** rooms follow boards, which a company already configures.
- **Leaderboards:** outside the product's scope; people are not ranked.

## Sources

[docs/banneret/relay-v1/README.md:770, 786, 807-809] [relay internal/hub/enrolment/server.go:311-314]
