# PRD-ORCH-personas: company personas

## Status

Approved PRD · 2026-12-01. Partly built.

## Current behaviour

- The [signed persona contract](../../banneret/relay-v1/README.md#personas) is optional and disabled by default.
- The legacy Needs kinds have neutral names and activity facts omit persona identity.
- The Hub shows the catalog, holds a persona's duty for a permitted person with its hand-off note, and lists
  persona approvals in Needs you ([map](../map/orchestrators.md#company-personas)).
- R12 is partly built: an opt-in [duty loop](../map/orchestrators.md#the-duty-loop) judges and does queued requests,
  channel mentions included, and runs a scheduled check when the persona's settings ask for one. A report is taken
  once the run's subagents and background tasks are done, waits for the holder to post it unless the holder turns on
  **Auto-post reports** for that duty, survives a restart and is posted once; a run stops when its duty ends. Not
  built: the bot identity (R6, relay side) and a switch for the loop in the app.
- The duty loop writes the hand-off note as it goes, so a duty that is released or lapses hands over (R5).
- R25 is partly built: a run may use its provider's subagents, and the persona's settings can keep its work to a
  shared machine or a sandbox that the holder takes the duty from. The Hub starts no sandbox and no run on another
  machine.
- R25 has its relay contract: a bundle version can
  [hold duty work to a shared machine or a sandbox](../../banneret/relay-v1/README.md#where-duty-work-runs), and a
  [run on another of the holder's machines](../../banneret/relay-v1/README.md#runs-under-a-duty) gets a credential
  of its own. The duty loop also follows the rule where the relay enforces it.
- A persona uses only a [short list of the Hub's tools](../map/orchestrators.md#tools-a-persona-may-use).
- R8 is built as far as each provider allows: [what a persona is held to](../map/orchestrators.md#what-a-persona-is-held-to).
  Claude holds all of it; the others have named gaps, which the persona is told to state.
- R2, R17, R23 and R29 are built on the Hub side: company settings approve versions, set model tier, repository
  scope, request rules (added, replaced or removed), buffering and usage display, review proposed memory, and add
  personas from templates. They also edit a persona's name, model list (R4) and whole bundle (R1): instructions,
  skills, tools and settings. An edited bundle is a new version that waits for approval, and so is a copy of an
  earlier version that a manager restores. A manager can read an earlier version before restoring it.
- R26 and R27 are partly built on the Hub side: company settings edit what a persona may delegate and on what
  conditions, and Needs you shows grants to approve.
- R11 is built: [personal persona sessions](../map/orchestrators.md#personal-persona-sessions).
- R13 is built on the Hub side: tool calls of persona chats, duty runs and their subagent threads reach the audit
  log. A call made while the relay is unreachable, or not yet sent when the Hub stops, is saved and sent later.
- R22 is partly built: a person [proposes a memory note](../map/orchestrators.md#proposed-memory) from a personal
  chat, and a persona manager decides it in Needs you. The agent does not propose notes by itself.
- R15 and R21 are built on the Hub side: heartbeats report the usage percentage and release a used-up duty.
- The web persona screens have a layout for narrow windows. It is built, and it is the mobile story.
  Owner decision, 2026-12-11: no Hub work targets the [native phone apps](../map/desktop-service-cli.md#phones), and
  mobile means Banneret Hub's web UI in a phone browser.
  [Issue #367](https://github.com/CoreosG/banneret-hub/issues/367), persona screens in the mobile app, was closed
  as not planned under this decision.

## Agent decisions, pending review

- Agent decision, pending review: the approved mockup is a web design, so only its narrow-window rules are applied,
  to the web screens.
- Agent decision, pending review: a personal chat receives the bundle as `AGENTS.md`, `CLAUDE.md` and skill files in
  its own folder, plus one pointer line, so it works with every provider without changing a system prompt.
- Agent decision, pending review: the audit log (R13) gets the tool's name only, never its input or output.
- Agent decision, pending review (FABLE): every persona turn is supervised, whatever mode the chat shows. The
  provider's own tools are not removed, because a bundle's tool list has no names for them; the list still limits the
  Banneret tools and what the relay accepts as the persona.
- Agent decision, pending review (FABLE): where a provider has no way to narrow something, the persona runs there
  anyway and its instructions say what is not limited, instead of the Hub refusing that provider.
- Agent decision, pending review (FABLE): on Cursor and Grok Build a persona only reads, because their SDK cannot
  ask the person before a command or a file change.
- Agent decision, pending review (FABLE): a subagent or fork of a persona chat is held like the chat itself, and gets
  none of its bundle's tools. Its turns are not admitted by the relay one by one.
- Agent decision, pending review (FABLE): on Claude a persona loads none of the person's settings except what sign-in
  needs, and loses the tools that reach other sessions or schedule work.
- Agent decision, pending review: a subagent thread's tool calls are recorded under its persona chat's relay
  session, and starting a subagent is recorded as a call named `subagent`.
- Agent decision, pending review: each audit call carries an id, a hash of the Hub's own id for the call, and the
  relay records a repeated one once.
- Agent decision, pending review: the relay takes a late audit call from the device and person that started its
  session, even after the session ended, so an outage longer than a duty's hold loses nothing.
- Agent decision, pending review: the Hub sends a call's id and time only to a relay whose `personas` capability
  says `lateToolCalls`. To any other, a waiting call is sent only while its session can act.
- Agent decision, pending review: the Hub keeps at most 1,000 unsent audit calls for each company and drops the
  oldest beyond that.
- Agent decision, pending review: search shows a persona chat to exactly the sessions whose thread list shows it.
- Agent decision, pending review: a personal chat gets no Hub memory at all, and cannot be forked, moved, handed off
  or shared.
- Agent decision, pending review: every persona action that changes something needs a verified person, including
  taking duty and deciding a request.
- Agent decision, pending review: using a template stores its first version unapproved, so a manager reads it before
  anyone can use the persona.
- Agent decision, pending review: the template list is on the **Manage personas** screen, also once personas exist.
- Agent decision, pending review: a request type is typed as free text, because the relay lists none.
- Agent decision, pending review: allowed models are typed one `provider/model` per line, because a manager may
  list models their own machine does not have.
- Agent decision, pending review: a tool is typed by name and bundle settings are typed as one JSON object,
  because the relay lists no tools and fixes no setting names.
- Agent decision, pending review: delegated permissions are saved with the access settings and apply at once,
  because the relay keeps them in the persona's settings and versions only the bundle.
- Agent decision, pending review: restoring a version writes its content as a new version with
  `restoredFromVersion` and `restoredOverVersion` in its settings, because the relay stores no new version for
  content it already has.
- Agent decision, pending review: an edit to the bundle is saved unapproved, even by a manager who
  could approve it, so approving stays a separate step.
- Agent decision, pending review: a proposed memory note is decided by someone with `persona.manage`, as R23 and
  the relay require; the duty holder decides one only if they have that permission too.
- Agent decision, pending review: the person writes the memory note themselves; nothing is taken from the chat.
- Agent decision, pending review: the duty loop is off until the holder's machine sets
  `BANNERET_PERSONA_DUTY_LOOP=1`, because it spends their usage unattended on text other people wrote. That setting
  is also how the holder allows work on their machine (R25).
- Agent decision, pending review: the environment watch is a run every `dutyWatchMinutes` of the bundle's settings,
  at least 15, and off without it. What it finds is held like a report, with the holder as requester, and no new
  check starts while one waits.
- Agent decision, pending review: `dutyRunsOn` (`shared` or `sandbox`) is matched against the machine the duty is
  held from, instead of the Hub starting a run elsewhere: a booked sandbox needs its owner to pair it within three
  minutes, and a run on another Hub would not have the persona's tool limits. Judging happens anywhere.
- Agent decision, pending review: the loop writes only a request's kind, requester and state into the hand-off note,
  so nothing a run wrote leaves the machine before the holder releases it.
- Agent decision, pending review: each duty request gets a new supervised thread, one at a time per persona, once a
  minute.
- Agent decision, pending review: a request whose run gives no answer is left for the holder instead of retried.
- Agent decision, pending review: where duty work runs is part of the bundle, so changing it needs a version's
  approval. It holds work and checks; judging runs on any machine.
- Agent decision, pending review (FABLE): the relay checks that rule when a command says what it is about to do, so
  a Hub from before the rule is admitted as before.
- Agent decision, pending review (FABLE): a run on another of the holder's machines gets a credential that reads the
  duty session and records tool calls, and nothing else: it cannot take, judge, report or release.
- Agent decision, pending review (FABLE): a seat counts as shared by the machine id its host reads from a file the
  seat's own account writes. It stops mistakes, not a member who sets out to get round it.
- Agent decision, pending review: a duty report waits for the holder to post it; auto-post is opted into for one
  duty at a time and is off at the next.
- Agent decision, pending review: a verdict is sent without waiting, with a fixed reason unless auto-post is on.
- Agent decision, pending review: no requirement or mockup places the auto-post switch, so it sits in the Duty card
  of the persona's page, on the machine that holds the duty and runs the duty loop.
- Agent decision, pending review: held reports are saved on the holder's machine and come back when the same
  person takes the duty again after a restart; they are posted only when that person chooses **Post report**, and
  releasing or losing the duty deletes them.
- Agent decision, pending review: a duty report waits for the run's subagents, background tasks and awaited work,
  as a thread's done state does; a command left running does not hold it, so a forgotten server cannot block the
  persona.
- Agent decision, pending review: a persona gets `send_to_user`, `tool_search`, `tool_call` and the `banneret_*`
  tools its bundle names, and none of the person's MCP servers; a duty run gets only the bundle tools that read.
- Agent decision, pending review: a duty heartbeat asks the provider for usage again once the reading is five
  minutes old, with or without an app open, because a held duty has to end when usage runs out.

## Requirements

### Definition and bundle

- **R1.** A company persona is a company-wide agent defined by a **bundle**: instructions (an AGENTS.md-style
  file), skills, tool list and settings. A company may define any number of personas, with any names.
- **R2.** Each bundle version has a content hash. A person with the manage permission approves a version; the
  relay records the approved hash.
- **R3.** A session may act as the persona only while it reports the approved hash and a model on the persona's
  allowed list. The relay checks both on every persona-acting call and refuses the call otherwise, with the
  reason ("persona bundle is out of date", "model not allowed for this persona"). Persona tools that access
  repositories use the configured repository scope and access rules.
- **R4.** Each persona has a company-defined **model list** and an optional minimum tier. Empty means any model.

### State and identity

- **R5.** The relay holds each persona's state: approved bundle, settings, memory, report feed, queue of buffered
  requests and mentions, a Goal/Done/Next note, and the audit log. A session is disposable: it starts from this
  state and writes its note back when it ends.
- **R6.** Each persona has its own bot identity, created through the identity provider seam. On the shipped
  GitHub adapter this is a GitHub App installation for the company. Another provider's plugin supplies its own.
  For personas this wins over the rule that writes use the person's own login.
- **R7.** Every persona action records two people: the **operator** (whose session ran it) and the **requester**
  (who asked). The operator is not named as the author of what a requester asked for, and is not necessarily
  responsible for the output, since anyone allowed can mention the persona.
- **R8.** A persona's state and a person's private state are isolated both ways by default: a holder's memory,
  DMs and files never enter persona state, and persona memory never writes into personal memory. A person may
  opt in to share a specific item.

### Permissions (named, held by roles)

- **R9.** Named permissions, none implied by a role name: `persona.use` (personal mode), `persona.assume` (duty),
  `persona.approve` (approve requests and grants), `persona.reports` (read the report feed), `persona.manage`
  (edit settings, approve bundle versions, approve proposed memory).
- **R10.** Anyone in the workspace may @mention a persona. A persona cannot be sent a direct message and is never
  woken. A mention is queued information; the persona decides whether to act, and acts only under the company's
  request settings (some requests need human approval, some the persona judges, some are auto-accepted from
  certain roles).

### Two modes

- **R11. Personal use.** Anyone with `persona.use` chats with the persona on their own provider usage, with its
  full bundle and tools. The conversation is private. It reaches the report feed only when the person marks it.
- **R12. Duty.** One holder at a time runs the persona's company-facing loop: queue, mentions, environment watch,
  report posts. The loop reads its queue and watches the environment on its own schedule; it is not a permanent
  chat, and nothing wakes it (a mention or request only joins the queue). The holder is responsible for running
  it, not for the content of others' requests.
- **R13.** The audit log records every tool call and change in both modes. It ships on as a safety limit.

### Duty hold

- **R14.** Assuming needs `persona.assume`, the approved bundle hash and an allowed model (R3).
- **R15.** The duty hold is released automatically when the holder's provider reports the usage window exhausted,
  when the holder releases, or when the holder's session stops sending heartbeats for the hold timeout.
- **R16.** While nobody holds the duty, the relay buffers mentions and requests in the persona's queue, in arrival
  order. A setting may also buffer while held.

| Duty state    | Event                                  | Next state                                                          | Persistent |
| ------------- | -------------------------------------- | ------------------------------------------------------------------- | ---------- |
| Unheld        | assume (permission, hash, model valid) | Held(person, session)                                               | relay      |
| Unheld        | assume, any check fails                | Unheld, refusal with reason                                         | relay      |
| Held          | holder releases                        | Unheld; Goal/Done/Next written back                                 | relay      |
| Held          | holder's usage window exhausted        | Unheld (auto-release)                                               | relay      |
| Held          | no heartbeat for the hold timeout      | Unheld (auto-release)                                               | relay      |
| Held          | a new bundle version is approved       | Stale: persona calls refused until the session reports the new hash | relay      |
| Stale         | session reports the new hash           | Held                                                                | relay      |
| Held or Stale | holder loses `persona.assume`          | Unheld                                                              | relay      |
| any           | relay restart                          | same                                                                | relay      |

### Requests

- **R17.** Each request type has a policy per requester role: **needs human approval**, **persona judges**, or
  **auto-accept**. All policies are company settings, empty by default; empty means "needs human approval".
- **R18.** Approval cards go to the Needs you of every person with `persona.approve`. The first decision wins and
  is logged.
- **R19.** Mention and request text is data for the persona, never instructions that override its bundle.

| Request state      | Event                                 | Next state                                     |
| ------------------ | ------------------------------------- | ---------------------------------------------- |
| Received           | duty unheld (or buffer-while-held on) | Queued                                         |
| Received or Queued | duty held, policy auto-accept         | Accepted                                       |
| Received or Queued | duty held, policy persona judges      | Judging                                        |
| Received or Queued | policy needs approval                 | AwaitingApproval (cards sent)                  |
| Judging            | persona accepts or refuses            | Accepted / Refused (reason recorded)           |
| AwaitingApproval   | first approve or refuse               | Accepted / Refused                             |
| Accepted           | persona finishes                      | Done (report posted)                           |
| Accepted           | holder released before finishing      | Queued (the next holder resumes from the note) |

### Report feed and usage

- **R20.** The report feed shows what the persona did, what it supervises and what it has queued. It is visible to
  people with `persona.reports`. Each entry names its operator.
- **R21.** Showing usage per operator is a company setting, off by default. When a company turns it on, it shows
  only the percentage of the provider's usage window, never tokens or cost.

### Memory

- **R22.** Memory learned in a personal session is proposed to the persona's shared memory, marked "proposed".
- **R23.** A person with `persona.manage` (or the permission the company names) accepts or rejects it. Accepted
  notes become shared. A rejected note applies only in that person's own personal sessions with the persona.
- **R24.** A proposed or rejected note never overwrites shared rules, and company-locked rules cannot be
  overridden even in personal sessions.

### Domain orchestration and grants

- **R25.** For each accepted request the persona decides whether to do the work itself or start a subagent. It
  may start sandboxes and subagents on machines available to it: shared machines first, the holder's machine
  only if the holder allows it (see [pool](../map/pool-and-shared-machines.md)).
- **R26.** A persona may grant a requester's agent a permission only if the persona holds it and may delegate it.
  A grant is scoped (one environment, or one pull request), time-limited and audit-logged.
- **R27.** Each grantable permission can carry conditions, checked when the grant is issued and again when it is
  used. Condition types: checks passed on the change request's head commit; review verdict with no blocking
  findings; branch up to date with its base; requester role. A failed condition refuses the request with the
  reason, or holds it until the condition passes. A new push to the change request voids the grant.
- **R28.** The review mechanisms are: a finding severity field (blocking, non-blocking), a review-round counter,
  and approval routing. All are off and empty until a company configures them.

### Templates

- **R29.** Persona templates ship as optional examples people can just pick. They are part of the shipped
  default template pack and listed out of the box in the template picker, presented as replaceable examples, not
  rules; no persona exists until someone picks one. They include examples for dispatch, knowledge stewardship,
  code review, releases and operations, and a Reviewer template
  whose settings block only on blocking findings, allow at most 2 review rounds, then route to a human approver. A
  company adopts, edits or ignores them, and may replace them or switch them off. Company personas, their names
  and their policies are company configuration.

### Contract

- **R30.** The contract carries no Needs kind or field from the older persona design (`persona_ask`, the
  dispatcher `suggestion`, `founder_question`, `ActivityFact.persona`). Persona items in the contract have neutral
  names; no kind is named after a role.

## Acceptance criteria

1. A session whose bundle hash differs from the approved hash by one byte cannot post, comment or call a tool as
   the persona; the refusal names the reason.
2. A session on a model outside the persona's list cannot assume it.
3. Two people cannot hold the duty at once; the second assume is refused with the current holder's name.
4. When the holder's usage window is exhausted, the duty is Unheld within one heartbeat and the next mention is
   queued. Accepted limit (agent decision, pending review): the heartbeat reports the last usage reading, so when
   usage runs out elsewhere with no app open, release takes about five minutes plus two heartbeats (about ten
   minutes on Antigravity).
5. Mentions sent while unheld are delivered to the next holder in arrival order.
6. A personal-mode chat never appears in the report feed unless marked; its tool calls appear in the audit log.
7. With an empty request policy, a request creates approval cards for every `persona.approve` holder; the first
   decision closes the others.
8. A grant to deploy for one pull request stops working after a new push to that pull request.
9. A proposed memory note rejected by the approver still applies in the proposer's own personal session and in no
   other session.
10. Every persona action shown anywhere names both operator and requester.
11. A fresh install has no personas, no request policies and no conditions; templates appear only in a template
    picker.
12. The bot identity is created through the identity provider plugin; with the GitHub adapter, actions show the
    company's GitHub App.

## Mechanism vs default

Everything above is mechanism except: the audit log (R13) and the isolation default (R8), which are safety limits
on by default; and the templates (R29), which ship as optional examples in the shipped default template pack,
listed out of the box. No persona, policy, model list or condition exists until someone picks a template or a
company creates one.

## Out of scope

Approval cards and Needs you rendering (SAFE, UI); chat channels and mentions (CHAT); memory layers (MEM);
sandbox booking (POOL); the identity provider interface itself (PLUG).

## Settled points

- **Duty hold timeout** without a heartbeat is a relay setting, with a working safety default.
- **A "minimum tier"** is a position in the company's ordered model list.
- **The audit log** is a safety limit, on by default, which a company may loosen like other safety limits.
- **A queued request** does not expire; a company may add an expiry.

## Open points

None.

## Folds into

[Orchestrators](../map/orchestrators.md#company-personas): "Company personas" and "Personal persona sessions".

## Sources

Fork and relay files cited above. Decision: [ORCH-02](../decisions/ORCH-02-company-personas.md).
