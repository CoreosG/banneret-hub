# PRD-TASK: Configurable board and lease rules

## Status

Approved PRD · 2026-12-01. Partly built. In the Hub, R6, R7, R9, R12 and R13 are built: they come from the
relay's workflow document, and without a key the Hub behaves as before (claim label `claimed`, no assignee hold,
no task limit). The relay serves none of the `leases` keys yet, and its own fold still reads `claimed`.

## Current behaviour

- Only issues labelled `delivery` become tasks; a board filter can only narrow that set
  [relay internal/hub/source/github/poll_work.go:608, 620, 654], [relay internal/hub/config/config.go:228-237].
- Board config accepts only mode `dev` and source `filter` [relay internal/hub/config/config.go:259-264].
- The five columns and their placement, the 7-day Shipped window and the hand-off-note Stuck rule (30 min / 45 min)
  are code [relay internal/hub/enrolment/board.go:46-50], [relay internal/hub/board/board.go:124, 178-197].
- The seven status rows and the labels they read (`needs:*`, `blocked`, `checked`) are code
  [relay internal/hub/enrolment/board.go:141-171], [relay internal/hub/relayviews/board.go:316-321].
- Stuck thresholds (1 h, 12 h, 30 min), the rule list and its order are code; `dev_red` reads the branch `dev`
  [relay internal/hub/source/github/rules.go:5-9], [relay internal/hub/source/github/poll_checks.go:23].
- The Hub offers the workflow document's `release.reasons` with their labels and free-to-continue presets, and the
  shipped list without it; the relay's shipped document lists the shipped seven
  [packages/contracts/src/leaseProtocol.ts:20-34], [apps/web/src/banneret/lease.logic.ts:25-58].
- The `claimed` label is a constant. A release adds the document's `leases.labels.paused` to open draft PRs, and
  none without it; the relay serves no `leases` key [packages/contracts/src/leaseProtocol.ts],
  [apps/server/src/banneret/lease/LeaseService.ts:405-411].
- The branch link `work/<n>-<slug>` and the `delivery:` PR keyword are code
  [relay internal/hub/relayviews/board.go:48], [relay internal/hub/source/github/poll_work.go:545-560].
- "Checked" requires the role id that holds sign-off today, a merge first and green checks, as a fixed rule; the live board never
  applies it [relay internal/hub/enrolment/board.go:83-104], [relay internal/hub/relayviews/board.go:303-306].

## Requirements

Each rule below becomes company configuration, read from the relay's workflow document. The mechanism holds no
value. The shipped default template sets the default each requirement names; it is enabled out of the box and a
company may replace it or switch it off. The template holds no label, link keyword or branch name that one
company created for its own use.

- R1. **Task selection.** A board source decides which tracker entries are tasks. No label is required by the
  product. Default: every open issue in the board's repositories.
- R2. **Columns.** A board mode is an ordered list of column ids and titles, with ordered placement rules over
  tracker and lease facts. Default: one mode with today's five columns and placement table.
- R3. **Status rows.** An ordered list of rows, each a condition over tracker facts that names a status and a
  sentence. Default: today's seven rows. The label names they read are part of the configuration.
- R4. **Stuck rules.** Each rule has an id, an on/off switch and a threshold. The integration branch per repository
  is configuration. Default: today's rules and thresholds; the integration branch is the repository's default
  branch. A company may set its own integration branch per repository in its configuration.
- R5. **Shipped and hand-off note.** The Shipped window and the hand-off-note Stuck rule are settings. Default:
  7 days, and the hand-off-note Stuck rule at today's 30 min / 45 min.
- R6. **Release reasons.** The list of reason ids and labels is configuration, with one reason marked as the
  catch-all. Each reason carries its "free to continue" starting value. The fold keeps reading unknown ids as the
  catch-all. Default: today's eight reasons and the three free-to-continue presets.
- R7. **Labels.** The claim label and the release label on draft PRs are settings; the release label may be off.
  Default: `claimed` and `paused`.
- R8. **Branch link.** The branch-to-task pattern and PR link keywords are settings. The mechanism holds no value;
  the shipped default template sets only the tracker's own closing keywords and no branch pattern (the Hub does not
  create `work/<n>-` branches; that pattern is one company's convention). A company may add its own keywords and
  branch patterns in its configuration.
- R9. **Assignee holds.** A setting `leases.assigneeCountsAsHold`. Default: off (only a claim holds; an assigned
  task is still in Taken but free to take).
- R10. **Checked.** Who may mark a task checked is a named permission held by roles, not a role name. Whether a
  reviewer may also be the checker, and whether merge and green checks are required, are settings. Default: the
  shipped sign-off rule. The live board applies the configured rule.
- R11. **Status writes.** Whether taking or releasing writes a tracker status (for example a Project Status) is a
  per-board setting. Default: off; taking never moves a card by itself.
- R12. The Hub reads release reasons, presets and labels from the relay, never from its own constants, and the
  plugin contract accepts any configured reason id.

### Per-person task limit

- R13. **Task limit.** An optional setting `leases.maxPerPerson`, a whole number above zero: the most tasks one
  person may lead at once, across all their machines. Empty by default, which means no limit. At the limit, a new
  Take or takeover request is refused before anything is written, by button, agent tool and hand-off alike.
  Releasing, finishing and withdrawing are never refused, and neither is a task the person already holds.

How the Hub builds it:

1. Count the tasks the relay's boards show the person holding, or about to take over.
2. Add the claims this machine wrote in the last 10 minutes, which the boards may not show yet.
3. Refuse when that count has reached the limit. If the boards cannot be read, refuse and say so.

The limit is a work rule the Hub applies, not a lock. A comment written on the tracker by hand, or two machines
taking at the same moment, can pass it, and a task on no board is not counted.

- Agent decision, pending review: "task lead" means a task the person holds a claim on, whether they or one of
  their agents took it.
- Agent decision, pending review: the setting is company configuration, `leases.maxPerPerson` in the workflow
  document, with one value for everyone.
- Agent decision, pending review: while a limit is set and the boards cannot be read, new takes are refused.

## Acceptance criteria

1. A relay with default configuration shows the same boards, columns, statuses and Stuck items as release 0.1.1307,
   except that issues without the `delivery` label also appear, Stuck reads each repository's default branch,
   and neither the `delivery:` keyword nor the `work/<n>-` branch pattern links a pull request.
2. A config that removes the `delivery`-only selection and narrows a board to label `marketing` shows exactly the
   open issues carrying `marketing`.
3. A config with a ninth release reason `vacation` offers it in the release dialog and the agent tool, writes
   `release: vacation`, and the feed shows its label.
4. Setting the `unreviewed` threshold to 2 h moves a ready PR unreviewed for 3 h to Stuck.
5. With the default template, a repository whose default branch is `main` reads `/branches/main` and never
   `/branches/dev`.
6. With the release label off, a release on a task with an open draft PR finishes as `released` and adds no label.
7. A role without the sign-off permission adding `checked` gives `valid: false`; a role with it gives `checked`.
8. With `assigneeCountsAsHold` on, an assigned task with no claim refuses Take with the assignee named.
9. No code path compares a release author's role name.
10. With the default template, a pull request that links a task only by the `delivery:` keyword does not link it.
11. With `leases.maxPerPerson` at 2, a person holding two tasks is refused a third before any tracker write; one
    holding one task takes it.
12. With no `leases.maxPerPerson`, a take reads no board and is never refused for a count.

## Mechanism vs default

- Mechanisms: ordered rule lists, thresholds, settings, the named sign-off permission.
- The mechanism holds no value. The shipped default template sets today's values (listed in the map's
  "Mechanism and shipped defaults" tables), except the integration branch and link keywords (R4, R8). It is
  enabled out of the box and a company may replace it or switch it off.
- Safety (unchanged): caps on notes, reason text, cards, boards, plan size.

## Out of scope

- A workflow builder UI, story points or a separate task database (deliberately outside the product).
- The workflow document's transport and schema (PRD-PLUG-neutral-1-provider-seams).
- Lease clocks and takeover ([PRD-TASK-lease-clocks-and-takeover](PRD-TASK-lease-clocks-and-takeover.md)).

## Settled points

- Agent decision, pending review: with `assigneeCountsAsHold` on, an assignee can still take their own task, and a
  holder removed by a takeover holds nothing by staying assigned.
- Agent decision, pending review: the Take button stays on a task held by assignment, and pressing it gives the
  refusal that names them.

## Open points

- Whether the shipped default template refuses a checker who also reviewed. The shipped code lets the checker
  have reviewed [docs/banneret/relay-v1/README.md:877-878]. The same-owner reviewer refusal is a separate review
  rule that the shipped default template sets ([CHAT-05](../decisions/CHAT-05-reviews-no-builtin-gate.md)).

## Folds into

[map/boards-and-maps.md](../map/boards-and-maps.md) and [map/tasks-and-leases.md](../map/tasks-and-leases.md).
