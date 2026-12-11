# PRD-SAFE: Signed machine policy with sandbox image pins

## Status

Approved PRD · 2026-12-01. The Hub's and the pool host's side is built; the relay's is not deployed. Both verify a
signed policy, report it, apply its sandbox image pins (R2, R5) and follow an [admin key rotation](#key-rotation).
The Hub applies its managed-policy keys to that company's workspace (R1, R3, R6), and the app shows an outdated or
refused policy (R4) [docs/banneret/relay-v1/README.md, "Signed machine policy"]. Acceptance 2 is superseded: a
document that limits the permission mode is refused. Rotation of the relay's own capabilities key is also built;
this policy does not use that key. So is the Hub's side of relay-issued tokens for company servers (below).

Every permission mode limit here is superseded by [SAFE-05](../decisions/SAFE-05-companies-dont-control-permission-mode.md):
a company never limits a person's permission mode.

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

## Superseded: supervised shell for network-trusting sources

Superseded by [SAFE-05](../decisions/SAFE-05-companies-dont-control-permission-mode.md). A relay cannot limit the
permission mode of a company's threads. A company server that trusts the machine's network accepts any process on a
member's machine; a per-person sign-in on the server is what refuses it.

## Current behaviour

- Each machine has T3's local **managed policy** (a file or OS policy) and reports its fingerprint to the relay as
  `policyFingerprint` [apps/server/src/banneret/relay/Facts.ts:74, 420-430; docs/user/managed-policy.md].
- No relay publishes a signed policy yet. A machine whose join offered no admin key behaves as if there were none.
- The Machines list marks a machine whose policy is outdated or was refused, and company pages say when this one
  refused it ([map](../map/workspaces-and-enrolment.md#machines-list-and-revocation)).

## Requirements

1. **R1. A company policy document.** The relay can serve one machine policy: managed-policy keys and sandbox
   image pins (image references by digest). It is empty by default. No key limits the permission mode; the
   `limits.maxRuntimeMode` once named here is superseded by
   [SAFE-05](../decisions/SAFE-05-companies-dont-control-permission-mode.md).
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
2. Superseded by [SAFE-05](../decisions/SAFE-05-companies-dont-control-permission-mode.md): no signed policy limits
   the permission mode.
3. A policy signed with the relay's own key, or altered after signing, is refused by every machine.
4. After the admin publishes a new policy, a machine that has not fetched it shows `policy outdated`.
5. A sandbox request for an image that is not pinned is refused when pins are set.

## Agent decisions

- Agent decision, pending review: the document takes two managed-policy keys, the ones the Hub can enforce per
  workspace: `limits.providers.allowedDrivers` and `limits.worktreeLayoutCommands`. A document with any other key is
  refused, the settings, the machine-wide limits and `limits.webhookTasks` included.
- Agent decision, pending review: the keys are checked where a turn starts and where a worktree command would run,
  not loaded into T3's managed policy, which covers the whole machine. A running turn finishes.
- Agent decision, pending review: a refused or not yet fetched policy keeps the limits of the applied one, and turns
  keep starting while the machine is outdated.
- Agent decision, pending review: a thread or project the Hub cannot place takes every joined company's limits.
- Agent decision, pending review: the provider limit also covers generated text (thread titles, branch names,
  commit messages, pull request text, review guides and dictation cleanup), because it sends the project's code to
  a provider. A refused provider counts as unavailable, so an allowed agent writes the text instead; with none
  ready, it fails with the policy's message. Model APIs count as refused, as under the machine's own managed policy
  [apps/server/src/banneret/textGenerationPolicy.test.ts].
- Agent decision, pending review: dictation cleanup names no project, and No project's text names no thread, so
  both take every joined company's provider limit.
- Agent decision, pending review: the provider limit also covers memory work (note capture, idle learning, chat
  summaries, rule reminders and repeat checks), because it sends chat text to a provider. A refused memory model is
  skipped for that chat, so the next allowed entry does the work; with none, the work is skipped, and the
  workspace's memory mode says why Banneret-only is unavailable. A model on this machine is not exempt
  [apps/server/src/banneret/memory/memoryChip.test.ts].
- Agent decision, pending review: a pool host accepts `limits` and enforces nothing from it.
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
- Agent decision, pending review: this machine's row follows what its own Hub verified, not the relay's report, so a
  machine that joined without the admin key is not marked on its own screen.
- Agent decision, pending review: another outdated machine that is connected gets the badge without the "when it's
  back online" note.
- Agent decision, pending review: so does every other outdated machine while the relay is unreachable, since the
  Hub does not know then whether it is offline.

## Mechanism vs default

- Mechanism: the signed document, verification, status, pins, limits, key rotation.
- Default: no policy, no pins, no limits.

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

Built, 2026-12-11 ([Rotating the admin key](../../banneret/relay-v1/README.md#rotating-the-admin-key)).

- Agent decision, pending review: the record travels as `keyRotation` in the `GET /machine-policy` reply, in the
  same form as the capabilities key's header.
- Agent decision, pending review: a Hub never rotates to the relay's capabilities key. A pool host does not keep
  that key, so it relies on the admin's signature alone.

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
