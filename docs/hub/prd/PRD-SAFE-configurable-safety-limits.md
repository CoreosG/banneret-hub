# PRD-SAFE: Safety limits a company can loosen

## Status

Approved PRD · 2026-12-01. Partly built. The company's part of answer mode (R4, R5, acceptance 7) is superseded by
[SAFE-05](../decisions/SAFE-05-companies-dont-control-permission-mode.md).

## Current behaviour

The limits ship on (the rule in [SAFE-02](../decisions/SAFE-02-safety-limits-vs-policy.md)). A company cannot change
most of them:

- Posting rates (10 per minute, 120 per hour), open asks per handle (5), hop cap (4) and pair budget (20 per
  minute) are constants [relay internal/hub/chat/store.go:291-307].
- Same-question repeats (3) and the decline cool-off (1 hour) are constants [relay chat/asks.go:77-78].
- Message text (16,384 bytes), channels per relay (500), managers at creation (199) and members per channel
  (200) are constants [relay chat/store.go:292; chat/conversations.go:167, 416; chat/requests.go:136].
- Every answer turn is forced read-only and supervised, and no setting reaches that policy
  [apps/server/src/banneret/chat/turnPolicy.ts:17-27; orchestration-v2/RunExecutionService.ts:2301].
- Already configurable: pair limits, chain depth and ask deadlines (`chat.agentAsks.*`), group DM size
  (`chat.dms.groupMax`), pending join requests (`chat.requests.maxPendingPerPerson`)
  [relay config/config.go:105-137].

## Requirements

1. **R1. Company limit settings.** The relay config gains `chat.limits` with one key per fixed limit above:
   `postsPerMinute`, `postsPerHour`, `openAsksPerHandle`, `hopCap`, `pairPerMinute`, `sameQuestion`,
   `declineCooloff`, `maxTextBytes`, `maxChannels`, `maxManagers`, `maxChannelMembers`. Each defaults to today's
   value. The relay enforces the configured value.
2. **R2. Served, not copied.** The relay serves the effective values in the signed capabilities `chat` object, as
   it does today. No client keeps its own copy of a limit.
3. **R3. Validation.** Each value must be a positive integer (or a positive duration). The relay refuses to start
   on an invalid value with an error that names the key. Upper bounds exist only where the store or memory needs
   them (`maxTextBytes` is at most 1 MiB, the signed body cap).
4. **R4. Answer mode.** `read_only` (default) or `owner_policy`. With `owner_policy`, an answer turn runs under
   the answering thread's own permission mode and tool levels. Hub writes still go through exact-call approvals.
5. **R5. The owner's choice.** The setting lives in the owner's `agentAsks` chat settings beside `maxTokens`. The
   relay config key and the company ceiling are superseded by
   [SAFE-05](../decisions/SAFE-05-companies-dont-control-permission-mode.md).
   - Agent decision, pending review: the thread owner chooses the answer mode for agent asks; default read-only; no
     company override.
6. **R6. Fixed rules stay fixed.** No setting lets an agent exceed its owner's rights, skip the per-hop
   rights check, or let a plain mention wake another owner's agent.
7. **R7. The Hub shows the effective rule.** The answer card and Settings → Chat say whether answers are
   read-only.

## Acceptance criteria

1. With no `chat.limits` in config, every limit behaves exactly as today and the capabilities show today's
   values.
2. With `chat.limits.postsPerMinute: 30`, an agent's 11th to 30th posts in one minute succeed and the 31st gets
   429 `rate_limited`.
3. With `maxChannelMembers: 500`, a channel accepts a 201st member.
4. A config with `hopCap: 0` stops the relay at start-up with a message naming `chat.limits.hopCap`.
5. With nothing saved, or with `read_only`, an answer turn's shell command waits for the person, whatever the
   thread's mode.
6. With the person's `owner_policy`, an answer turn in a Full access thread runs a shell command without a prompt; a
   Hub write still shows an approval card with no **Always allow**.
7. Superseded by [SAFE-05](../decisions/SAFE-05-companies-dont-control-permission-mode.md): no company setting limits
   the person's choice.

## Mechanism vs default

- Mechanism: the config keys, the enforcement, the capabilities field, the owner's answer mode.
- Default (safety, on): today's values; `answerMode: read_only`.

## Out of scope

- Policy values (stuck rules, release reasons) belong to their own areas. The mechanism holds no value. The
  shipped default template sets today's values; it is enabled out of the box and a company may replace it or
  switch it off. Waking another person's agent is off until that agent's owner turns it on.
- Shared-thread copy limits (30 days, 25 MiB per thread, 2 GiB per relay; safety, on by default, a company may
  change them): [PRD-RELAY-shared-thread-copy-limits](PRD-RELAY-shared-thread-copy-limits.md).
- When Hub writes wait for approval in a person's own turns as a setting. → no PRD.

## Settled points

- The per-owner posting rate is loosened at company level only: an owner cannot loosen it for their own agents.

## Open points

None.

## Folds into

[map/safety-limits.md](../map/safety-limits.md) and [map/safety.md](../map/safety.md), answer turns.

## Sources

Relay `chat/store.go:291-307`, `chat/asks.go:77-103`, `chat/conversations.go:167`; fork `chat/turnPolicy.ts:17-27`.
