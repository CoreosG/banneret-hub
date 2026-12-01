# PRD-SAFE: Approval requests as a general mechanism

## Status

Pending approval. Partly built.

## What an approval request is

An **approval request** asks people with a named permission to approve or decline one exact piece of work
before an agent or persona carries it out. It names a request type, the exact revision, the steps and the
evidence. It is different from an exact-call approval, which holds one tool call on the agent owner's machine
([map/safety.md](../map/safety.md)).

## Current behaviour

The relay has one implementation, built for one company:

- **Storage on GitHub only.** A request is a JSON document in a GitHub issue body. A decision is a bot comment
  carrying a receipt [relay internal/hub/requests/github.go:20-60; requests/requests.go:137-160].
- **One role id only.** Deciding and a valid approval both require the role id `founder` (a code literal)
  [relay requests/requests.go:107, 188; web/phase3_personas.go:94, 111; cmd/hub/phase3_needs.go:104-105].
- **Company literals.** Evidence and asker links must point at one hard-coded organisation on github.com
  [relay requests/requests.go:79; requests/github.go:37; cmd/hub/phase3_requests.go:23-30]. Requests are allowed
  only in three hard-coded repository names [relay policy/policy.go:53-55]. The card's command names one
  hard-coded persona [relay requests/requests.go:253].
- **Latest decision wins.** A later decision comment replaces an earlier approval
  [relay requests/requests.go:182-190]. Exact-call approvals use first decision wins
  [apps/server/src/banneret/plugins/approvalStore.ts:117-148].
- **Not in relay-v1.** Requests appear only on the relay's own browser pages and their Needs list
  [relay cmd/hub/phase3.go:235; web/needs.go:189-210]. The relay-v1 `/needs` has no request kind
  [relay enrolment/needs.go], so no Hub shows them.
- **Kept and worth keeping:** the request type pattern `[a-z][a-z0-9-]{0,39}`, binding to an exact 40-hex commit,
  a steps digest and a request fingerprint, re-checking the approver's current rights, size caps (50 steps, 50
  evidence links, 20,000 bytes) and the secret scan [relay requests/requests.go:64-88, 95-111, 188-190].

## Requirements

1. **R1. Company request settings.** The relay config holds a list of request types. Each type has an id, a
   title, the permission that may approve it, and its handling: `human` (a person approves), `persona` (the
   persona judges), or `auto` (accepted from named roles). The list is empty by default.
2. **R2. Named permission.** Approving checks the type's permission on the approver's current role, never a role
   name. The four-role template grants `requests.approve` to its admin role (agent decision, pending approval of key name).
3. **R3. Stored on the relay.** Requests and decisions are relay records. Recording them on the work tracker is
   an optional provider step (GitHub comment today), not the record.
4. **R4. Exact binding kept.** A request binds to an exact revision, a steps digest and a fingerprint. Any change
   to them, or a new push to the revision, makes an approval stale.
5. **R5. Routing.** A waiting request is a Needs you item, kind `approval_request`, for every person who holds the
   type's permission and may see the task. Its title is neutral and holds no request text.
6. **R6. First approval wins.** The first decision by an eligible person closes the request. A later decision gets
   409 with the first decider's name. Every decision is logged with who, when and the fingerprint.
7. **R7. Provider-neutral links.** Task, evidence and asker links come from the work tracker adapter. No
   organisation, repository or host name is in code.
8. **R8. No hard-coded persona.** The card's next step comes from the request type's settings, or is absent.
9. **R9. Contract.** relay-v1 gains list, read and decide calls for requests, and the Hub shows the card in Needs
   you and the task panel.

## Acceptance criteria

1. With no request types configured, no request can be created and no request item appears anywhere.
2. With a type `release` approved by `requests.approve`, a person whose custom role holds that permission (and is
   without the template role named Founder) can approve; a person without it gets 403 `role_permission_missing`.
3. Two eligible people see the same item in Needs you. The first to approve closes it; the second sees who
   approved.
4. A push that changes the revision marks an approval stale, and the item returns to Needs you.
5. A relay configured with a non-GitHub work tracker accepts and decides a request with evidence links on that
   tracker.
6. An agent reading `banneret_needs` sees the request item only with the fixed hidden title.
7. Searching the relay and fork code finds no organisation or repository name literal and no `RoleFounder` check in
   the request path.

## Mechanism vs default

- Mechanism: request types, the permission check, routing, first-approval-wins, binding, the contract.
- Shipped default: no request types. A company's own configuration may add, for example, a release type.

## Out of scope

- Persona request policies and who may assume a persona: [orchestrators.md](../map/orchestrators.md) and the
  personas PRD.
- Removing every `founder` literal across the relay: the provider-neutrality PRD
  ([plugins-and-capabilities.md](../map/plugins-and-capabilities.md)).
- Pull-request approvals by the repository's own rules (branch protection, code owners): unchanged.

## Open points

- The permission key name and whether each type may name several permissions (agent decision, pending approval: one).

## Folds into

[map/safety.md](../map/safety.md), a new "Approval requests" section.

## Sources

Relay `requests/`, `web/phase3_personas.go`, `cmd/hub/phase3_needs.go`, `cmd/hub/phase3_requests.go`, `policy/policy.go`; fork `plugins/approvalStore.ts`.
