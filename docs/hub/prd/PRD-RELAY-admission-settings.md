# PRD-RELAY: Admission settings (approval, approval wait, network identity, two-factor)

## Status

Approved PRD · 2026-12-01. Partly built. The Hub's join screens say "an approver" or "a company admin" and show
the deadline the relay sends (the Hub half of R10). The relay settings are not built.

## Current behaviour

- A person not yet admitted always waits for approval; nothing can switch approval off
  [relay `internal/hub/store/relay.go:351-357`].
- The wait is fixed at 7 days, then `approval_expired` [store/relay.go:30, 172-173]. The Hub and the relay page
  repeat "7 days" in text [enrolment/browser.go:82, 89; fork `apps/web/src/banneret/enterprise.logic.ts:84`].
- Approvers are holders of `relay.admin` through a check named `RequireFounderFresh` [enrolment/server.go:232-233;
  auth/member.go:16-29]. Text says "a founder" [browser.go:82; enterprise.logic.ts:70, 96, 198;
  EnterpriseWizard.tsx:308].
- The network identity check is on unless `networkIdentity` is `none` [config/config.go:183-184;
  cmd/hub/main.go:569-571].
- With `networkIdentity: none`, signed `/relay/v1` calls pass the gate, but the browser pages (sign-in, confirm,
  approve) still require a `Tailscale-User-Login` header [auth/service.go:188-196, 205-208;
  auth/enrol.go:96-101]. Approval also requires the person's network login [enrolment/browser.go:233;
  auth/member.go:40-46]. The `staff` table requires a Tailscale login per person [store/durable.go:212;
  staffcmd/run.go:42-52]. So a relay cannot admit anyone without Tailscale.
- The identity source must require two-factor; if it does not, every member is refused [auth/watch.go:124-143,
  323-334]. The admission watch period (10 min) and grace (30 min) are constants [auth/watch.go:303, 341].
- Outside collaborators require network identity [config/config.go:418-420].

## Requirements

- R1. `hub.json` gains an `admission` block. Unknown keys stay refused.
- R2. `admission.approval`: `required` (default) or `none`. With `none`, a person admitted by the identity source
  who types the right code is approved at once and added with `roles.default`.
- R3. `admission.approver`: the permission an approver must hold. Default `enrolment.approve` (held by the Founder
  role template in the shipped pack). Checks use this permission, never a role id.
- R4. `admission.approvalWait`: a duration, or absent. The mechanism holds no value: an absent key means a waiting
  join does not expire; it ends only when approved, declined, cancelled by the person, or when the person is
  removed. The shipped default template sets `7d`; it is enabled out of the box and a company may replace it or
  switch it off. The pending-pairing caps (`DefaultLimits`) still apply.
- R5. `networkIdentity` defaults to `none`. `tailscale` stays the shipped driver behind a small interface that returns
  the caller's network login for a request.
- R6. With `networkIdentity: none`, every browser page (sign-in, confirm, staff page, approval) works without a
  network login, approval needs none, and a person's stored network login is optional.
- R7. `admission.requireTwoFactor`: default `true` (safety). When `false`, the identity source's two-factor setting
  is not checked for members.
- R8. `admission.recheckMinutes` (default 10) and `admission.graceMinutes` (default 30) replace the constants.
- R9. Outside collaborators may require a network identity through `admission.outside.requireNetworkIdentity`
  (default `true`, today's behaviour).
- R10. Text on the relay page and in the Hub says "an approver" and shows the configured wait, or no wait. No role
  name appears.
- R11. The contract states approval and its optional deadline as relay configuration, not as fixed values
  (relay-v1/README.md step 5).

## Acceptance criteria

1. A relay whose configuration has no `admission.approvalWait` key (the template switched off): a new person's join
   goes to `awaiting_approval` and stays there after 8 days.
2. A relay started from the shipped default template (`admission.approvalWait: "7d"`): the join is `expired` /
   `approval_expired` after 7 days.
3. With `admission.approval: "none"`, a new person who types the right code gets `approved` and is admitted with
   `roles.default`.
4. A holder of a custom role with `enrolment.approve` (or the configured approver permission), and without
   `relay.admin`, can approve.
5. A relay started with no `networkIdentity` key and no Tailscale proxy header lets a person sign in, confirm a code,
   be approved and make signed calls.
6. With `networkIdentity: tailscale`, today's checks hold: a mismatched login is refused
   `network_identity_mismatch`.
7. With `requireTwoFactor: false` and an identity source without two-factor, members are admitted.
8. No relay page or Hub screen shows the word "founder", or a number for the approval wait unless one is set in
   configuration.
9. The conformance suite covers 1, 3, 4 and 5 through the control surface.

## Mechanism vs default

- Mechanism: the four settings, the network-identity interface.
- Safety limits, on by default: approval required (a company may set `none`); two-factor required; recheck 10 min,
  grace 30 min.
- Approval wait: the mechanism holds no value. The shipped default template sets 7 days; it is enabled out of the
  box and a company may replace it or switch it off.
- Network identity: `none` by default (R5).

## Out of scope

- Replacing GitHub as the identity source and staff directory: PRD-PLUG-neutral-1-provider-seams
  ([PRD-PLUG-neutral-1-provider-seams](PRD-PLUG-neutral-1-provider-seams.md)).
- Role permissions for outside collaborators: [roles-and-permissions.md](../map/roles-and-permissions.md).

## Settled points

- The key names are `admission.*`. An absent wait means "no expiry", not "expire at once".
- Agent decision, pending review: an expired approval reads "in time" with no duration, because the Hub is not
  sent the configured wait with that result.
- Two-factor stays on by default as a safety limit. The rule in
  [RELAY-03](../decisions/RELAY-03-new-person-approval-is-safety.md) names it an admission setting with today's
  values only for outside collaborators.

## Open points

None.

## Folds into

[workspaces-and-enrolment.md](../map/workspaces-and-enrolment.md), [relay-data-and-config.md](../map/relay-data-and-config.md).

## Sources

relay-v1/README.md:38-89 (Enrolment); docs/banneret/enterprise.md:19-25, 54-62.
