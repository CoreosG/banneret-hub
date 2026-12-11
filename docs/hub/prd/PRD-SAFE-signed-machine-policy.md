# PRD-SAFE: Signed machine policy with sandbox image pins

## Status

Approved PRD · 2026-12-01. Partly built. The Hub and the pool host verify a signed policy, report it and apply its
sandbox image pins (R2, R5), and the Hub carries `policy outdated` as data
[docs/banneret/relay-v1/README.md, "Signed machine policy"]. Not built: the relay side, managed-policy keys (R1, R3,
R6, acceptance 2), the label in the Machines list (R4) and rotation of the admin key (designed below). Rotation of
the relay's own capabilities key is built; this policy does not use that key. One narrow company limit on permission
modes is also built, and so is the Hub's side of relay-issued tokens for company servers (both below).

## Built: Hub side of relay-issued tokens for company servers

2026-12-10, #601. A relay may set `auth.issuer: relay` on a `bearer_per_person` source. The Hub then gets,
renews and ends each person's token through the relay, with nothing to paste
([protocol](../../banneret/relay-v1/README.md#relay-issued-source-tokens),
[map](../map/plugins-and-capabilities.md#signing-in-to-a-company-source)). Off when absent.

Limit: the Hub's secrets are files the person's own OS user can read, the machine key among them. A Full access
shell can no longer just call the server, but an agent that deliberately reads those files can take the token or
get its own.

Rollout: Hubs update first, then servers enforce introspection, then `hub.json` switches the server to
`issuer: relay`. Not built: the relay's side, and any company server's introspection check.

- Agent decision, pending review: a new token whose server does not answer the `initialize` check is saved
  anyway, because issuing it already ended the old one.
- Agent decision, pending review: after a 401 the Hub gets one new token and sends the same request again; a 401
  to that token marks the sign-in expired. Which token was the second try is kept in memory only.
- Agent decision, pending review: after `feature_unavailable` the Hub shows the Sign in card with the relay's
  message and asks again only when the person presses Sign in, even once the relay turns the feature on.
- Agent decision, pending review: after `forbidden` the sign-in shows Refused with the relay's message, and only
  Sign in asks again.
- Agent decision, pending review: only `network_identity_mismatch`, a 403 to the capabilities read, the heartbeat,
  the secret-pattern read the heartbeat needs or a setup call, and a refusal to let this machine leave mark the
  relay connection forbidden. Any other 403, from lists and new calls too, goes to whoever asked.
- Agent decision, pending review: a relay view that gets a 403 shows the relay's message with the relay account,
  and "<relay> does not allow this." only when the relay sent no message.
- Agent decision, pending review: a failed token call waits `Retry-After`, or 30 s without one; an agent's
  request waits at most 5 s for a new token and uses the old one meanwhile; Sign in ignores the wait.
- Agent decision, pending review: a saved relay token counts as no sign-in once the source goes back to pasted
  tokens, and a pasted one counts as none where the relay issues them.

A sign-out the relay does not confirm is saved on the machine and sent again until it does
([map](../map/plugins-and-capabilities.md#signing-in-to-a-company-source)). The person sees something only when the
relay refuses it.

- Agent decision, pending review: the owed sign-out is a flag on the signed-out record, written before the
  `DELETE`, so a Hub that stops mid-call still sends it.
- Agent decision, pending review: `204`, `404 not_found` and any 403 end it. Every other failure is sent again
  until the token expires.
- Agent decision, pending review: after a 403 the signed-out sign-in card says the old token may still work, with
  the relay's message. The relay connection's own state does not change.
- Agent decision, pending review: the wait doubles from 30 s to 30 min and restarts at 30 s after a Hub restart.
  A `Retry-After` replaces it.
- Agent decision, pending review: the flag outlives a moved or dropped server and leaving the relay, so the Hub
  asks for no token there until the relay confirms.
- Agent decision, pending review: the owed servers are listed in the secret store, so a dropped server is retried
  too. Where the Hub no longer knows when the token expires, it retries for 30 days.

## Built: supervised shell for network-trusting sources

A company source with auth `none` accepts any process on a member's machine, so a Full access shell reaches it
around the Hub's tool levels and approvals. A relay may set `auth.supervisedShell: true` on that source; the Hub
then refuses to run that company's threads above Auto-accept edits
([safety](../map/safety.md#permission-modes-and-managed-policy-inherited-from-t3-code)). It only ever restricts,
so it needs no admin signature. Not built: the reference relay does not publish the field yet, and the composer
does not grey out the refused modes (needs a mockup).

- Agent decision, pending review: the Hub-side fix is a permission-mode limit, because the Hub cannot stop a
  Full access shell from reaching a server on its own network any other way.
- Agent decision, pending review: the switch is per source (`auth.supervisedShell`, only with `none`), off when
  absent, so it lifts by itself once the server asks each person to sign in.
- Agent decision, pending review: the limit is Auto-accept edits, not Auto, because Auto lets the provider
  approve a command without the person.
- Agent decision, pending review: it limits only that company's threads, so Personal work stays like T3 Code even
  though it shares the machine's network.
- Agent decision, pending review: a thread whose workspace cannot be told takes the limit.
- Agent decision, pending review: a turn above the limit is refused with the managed-policy message; the Hub does
  not lower the thread's mode on its own.

## Current behaviour

- Each machine has T3's local **managed policy** (a file or OS policy) and reports its fingerprint to the relay as
  `policyFingerprint` [apps/server/src/banneret/relay/Facts.ts:74, 420-430; docs/user/managed-policy.md].
- No relay publishes a signed policy yet. A machine whose join offered no admin key behaves as if there were none.
- Nothing on screen tells a person or an admin that a machine runs a different policy than the company wants.

## Requirements

1. **R1. A company policy document.** The relay can serve one machine policy: managed-policy keys (for example
   `limits.maxRuntimeMode`) and sandbox image pins (image references by digest). It is empty by default.
2. **R2. Signed by a company admin key.** The policy is signed with a key held by a company admin, never with the
   relay's own key. The public half is stored in each machine's join record at join time. A compromised relay
   therefore cannot forge a policy.
3. **R3. Machines pull.** A joined machine fetches the policy, verifies the signature with the stored public
   key, and applies it as its managed policy for that workspace's work. A bad signature is refused and reported.
4. **R4. Status.** Each machine reports the fingerprint it applied. The Machines list shows `policy outdated`
   when it differs from the relay's current policy.
5. **R5. Sandbox pins.** A sandbox on a shared machine starts only from a pinned image when pins are set. The pool
   page owns how sandboxes start.
6. **R6. Local policy stays stronger.** A machine's own OS-level managed policy still applies. Where both set a
   limit, the stricter value wins.

## Acceptance criteria

1. A relay with no policy changes nothing on any machine.
2. A signed policy setting `maxRuntimeMode: auto-accept-edits` stops a Full access thread from running in that
   company's workspace until it is lowered.
3. A policy signed with the relay's own key, or altered after signing, is refused by every machine.
4. After the admin publishes a new policy, a machine that has not fetched it shows `policy outdated`.
5. A sandbox request for an image that is not pinned is refused when pins are set.

## Agent decisions

- Agent decision, pending review: the document carries sandbox image pins only; one with any other key,
  managed-policy keys included, is refused until the Hub can enforce them per workspace.
- Agent decision, pending review: the applied fingerprint goes in the existing `policyFingerprint` fact, in place of
  the local managed policy's.
- Agent decision, pending review: no feature flag, since nothing runs unless a join approval offers an admin key.
- Agent decision, pending review: a policy that fails verification turns the workspace's company features off until
  one verifies; a 404 or an unreachable relay keeps the applied policy.
- Agent decision, pending review: joining again keeps the applied policy; a different admin key replaces it, and
  leaving the workspace drops it.
- Agent decision, pending review: an approval that offers the relay's own key as the admin key is refused.
- Agent decision, pending review: the Hub does not apply image pins to bookings on personal hosts.
- Agent decision, pending review: an outdated Hub books no shared sandbox, and a pool host that has the key but no
  clear answer yet starts none.

## Mechanism vs default

- Mechanism: the signed document, verification, status, pins.
- Default: no policy, no pins.

## Out of scope

- Sandbox isolation and the queue: [pool-and-shared-machines.md](../map/pool-and-shared-machines.md).
- What a company puts in its policy.

## Key rotation

Agent decision, pending review: the admin rotates with a record signed by the key each machine stores,
carrying the next public key; a machine stores the next key once a policy signed with it verifies.

- The record signs its own first line (`relay/v1/machine-policy/key-rotation`), the relay origin, the stored
  key and the next key, so it cannot be replayed from another relay or from the capabilities key.
- The relay only carries the record. It cannot make one, so R2 holds.
- A lost admin key, or a machine that missed two rotations, needs a new join.

Agent decision, pending review: the relay's capabilities key rotates the same way, without a flag, because a
record acts only on a pinned join and only when the pinned key signed it
([Rotating the key](../../banneret/relay-v1/README.md#rotating-the-key)).

Agent decision, pending review: turning company features off after a failed capabilities verification is a
per-machine flag, `BANNERET_CAPABILITIES_FAIL_CLOSED=1`, off by default; verification itself still starts only
when a relay offers a key at enrolment.

## Folds into

[map/safety.md](../map/safety.md), Permission modes and managed policy; and the pool page for pins.

## Sources

Fork `relay/Facts.ts`, `docs/banneret/enterprise.md:422-424`, `docs/user/managed-policy.md`.
