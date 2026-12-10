# PRD-RELAY: The contract describes the current shape only

## Status

Approved PRD · 2026-12-01. Partly built. The contract makes no promise about minor versions or older relays
(R1) and states the current-shape rule once (R2). R3–R8 are not built.

## Current behaviour

- The contract promises versions it will not keep: "New fields come with a new minor version"
  [relay-v1/README.md:433]; "wait for a later minor version" [relay-v1/README.md:757]; "Older relays omit both"
  [relay-v1/README.md:1936].
- It carries items for personas and a dispatcher that do not exist: `ActivityFact.persona`
  [relay-v1/openapi.yaml:6255] and the Needs-you kinds `persona_ask`, `suggestion`, `founder_question`
  [relay-v1/README.md:300-302; openapi.yaml:2528-2536, 6435-6437]; `founder_question` is also in the Hub's labels
  [apps/web/src/banneret/enterprise.logic.ts:335].
- The machine and pairing endpoints say "founders" where the relay checks `relay.admin`
  [relay-v1/README.md:27-28, 279-283; relay `internal/hub/enrolment/machines.go:73-91, 168`].
- The poll answer can carry an outside-collaborator reason that the poll schema's `reason` enum does not list
  [relay `internal/hub/enrolment/browser.go:243-248`, `enrol.go:206-212`, `store/relay.go:593-597`;
  openapi.yaml:6165-6176].
- The README says the Hub's counter is "Unix time in milliseconds × 1000, plus a sequence number 0–999" and that
  the Hub "needs no stored counter" [relay-v1/README.md:131-133]. The Hub uses the last counter + 1 when the clock
  has not moved on, with no 0–999 cap, and saves its highest counter [apps/server/src/banneret/relay/RelaySigning.ts:61-100;
  Enrolment.ts:325, 779, 803-829].

## Requirements

- R1. Remove every promise about minor versions or older relays from the README and `openapi.yaml`.
- R2. State once, in the README's opening section: `/relay/v1` and `version` fields name the current shape; before
  launch no compatibility is kept.
- R3. Remove `ActivityFact.persona` and the kinds `persona_ask`, `suggestion`, `founder_question`, from the spec,
  examples, fake relay, Go mirror and Hub. They come back with neutral names when personas are specified
  ([PRD-ORCH-personas](PRD-ORCH-personas.md)).
- R4. Every "founder" in the contract that names a power becomes the permission the relay checks.
- R5. The pairing `reason` enum lists every reason a relay may send, or the relay maps outside reasons to listed ones.
- R6. The fake relay, the conformance suite and the Go mirror change in the same pull request (FAKE.md, "Changing the
  spec").
- R7. README "The counter is time-based" states that the Hub saves its highest counter and waits for the clock to
  pass it after a restart, and drops "needs no stored counter" and the 0–999 sequence.
- R8. The capabilities document and its feature flags say which features a relay has; they never stand for a
  contract version, and a new field comes with no new-version promise.

## Acceptance criteria

1. `grep -n -i 'minor version\|older relays'` over `docs/banneret/relay-v1/` finds nothing.
2. `grep -n 'persona_ask\|founder_question\|"suggestion"'` over the contract, examples, fake and Hub finds nothing.
3. `grep -n -i founder` over the contract finds no sentence that grants a power by role name.
4. Every reason the Go relay can put in a poll answer validates against `EnrolPollResponse`.
5. The conformance suite passes against the fake and the Go relay.

## Mechanism vs default

Documentation and shape change; no setting.

## Out of scope

The external plugin contract's versioning ([PRD-PLUG-plugin-contract-versioning](PRD-PLUG-plugin-contract-versioning.md)).

## Open points

None.

## Folds into

[relay.md](../map/relay.md) "The contract and its versioning rule".

## Sources

docs/banneret/relay-v1/FAKE.md:163-177.
