# PRD-SAFE: Approval requests as a general mechanism

## Status

Approved PRD · 2026-12-01. Relay-v1 contract adopted. Hub UI implemented for review.

## What an approval request is

An **approval request** asks people with a named permission to approve or decline one exact piece of work
before an agent or persona carries it out. It names a request type, the exact revision, the steps and the
evidence. It is different from an exact-call approval, which holds one tool call on the agent owner's machine
([map/safety.md](../map/safety.md)).

## Current behaviour

- Relay-v1 defines [approval requests](../../banneret/relay-v1/README.md#approval-requests) and neutral Needs
  items for relays that advertise the capability.
- Today, Needs you and the Task panel show approval requests on relays that offer them.

## Requirements

1. **R1. Company request settings.** The relay config holds a list of request types. Each type has an id, a
   title, the permission that may approve it, and its handling: `human` (a person approves), `persona` (the
   persona judges), or `auto` (accepted from named roles). The list is empty by default.
2. **R2. Named permission.** Approving checks the type's permission on the approver's current role, never a role
   name. The four-role template grants `requests.approve` to its admin role.
3. **R3. Stored on the relay.** Requests and decisions are relay records. Recording them on the work tracker is
   an optional provider step (GitHub comment today), not the record.
4. **R4. Exact binding kept.** A request binds to an exact revision, a steps digest and a fingerprint. Any change
   to them, or a new push to the revision, makes an approval stale.
5. **R5. Routing.** A waiting request is a Needs you item, kind `approval_request`, for every person who holds the
   type's permission and may see the task. Its title is neutral and holds no request text.
6. **R6. First approval wins.** The first decision by an eligible person closes the request. A later decision gets
   409 with the first decider's name. Every decision is logged with who, when and the fingerprint.
7. **R7. Configured repository access.** Task, evidence and asker links come from the configured work tracker.
   The relay applies configured repository access when it accepts a request and when it checks who may decide it.
8. **R8. Persona selection.** The request type's settings select the persona and the approval card's next step
   when a persona is configured. Without a persona selection, the card omits that step.
9. **R9. Contract.** relay-v1 gains list, read and decide calls for requests, and the Hub shows the card in Needs
   you, Today and the Task panel.
10. **R10. Opt-in.** The signed relay flag enables this feature per relay. The Asks, Review requests and
    Provider integrations switches must also be on. Tracker comments continue to work independently.
11. **R11. People decide in the Hub.** This slice exposes no agent tool for deciding. If the Hub adds one
    later, the company must grant that permission explicitly. It will never be a Hub default.
12. **R12. Confirmation.** Approve and Decline both show the bound commit and focus Cancel. Decline uses
    a neutral button because someone can ask again. Red is reserved for irreversible deletes.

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
7. A request outside the configured repository scope is refused. A person with the approving permission can
   decide a request only if they also have access to its repository.
8. Changing a request type's configured persona changes the persona shown on its approval card. A request type
   with no persona selected shows no persona step.

## Mechanism vs default

- Mechanism: request types, the permission check, routing, first-approval-wins, binding, the contract.
- Shipped default: no request types. A company's own configuration may add, for example, a release type.

## Out of scope

- Persona request policies and who may assume a persona: [orchestrators.md](../map/orchestrators.md) and the
  personas PRD.
- Removing every `founder` literal across the relay: the provider-neutrality PRD
  ([plugins-and-capabilities.md](../map/plugins-and-capabilities.md)).
- Pull-request approvals by the repository's own rules (branch protection, code owners): unchanged.

## Settled points

- Each request type names one approving permission. The key the four-role template grants is `requests.approve`
  (R2).

## Open points

None.

## Folds into

[map/safety.md](../map/safety.md), a new "Approval requests" section.

## Sources

Relay `requests/`, `web/phase3_personas.go`, `cmd/hub/phase3_needs.go`, `cmd/hub/phase3_requests.go`; fork `plugins/approvalStore.ts`.
