# PRD-SAFE: Secret scan on chat, with one shared pattern list

## Status

Pending approval. Not built.

## Current behaviour

- The relay stores chat messages, DMs and progress messages with no secret scan. The relay chat package never
  calls the scanner [relay internal/hub/chat/*.go; secretscan is used only by taskthreads, work, personas and
  requests].
- The Hub composer shows no warning before a chat message with a token is sent.
- Three pattern lists exist and differ:
  - relay `internal/hub/secretscan/patterns.json` (private keys, `Bearer`, `client_secret`, …);
  - fork `apps/server/src/banneret/agents/handlers.ts:60-64` (answer masking: Slack, GitLab, Google, JWT, …);
  - fork `apps/server/src/banneret/memory/files.ts:11-17` (memory notes).

## Requirements

1. **R1. One built-in list.** One pattern file is the product's built-in list. The relay embeds it. The Hub
   ships the same file. It is the union of today's three lists.
2. **R2. Company changes.** A relay may name an extra pattern file in its config. Its patterns are added to the
   built-in list for that relay. The same file may switch off a built-in pattern for that relay. The relay serves
   the effective list to joined Hubs.
3. **R3. Scan before storing.** The relay scans the text, card and choices of every chat post, edit, reply,
   progress update, ask and answer before it stores them. A match is refused with 400 `secret_detected` and a
   message that names no part of the match.
4. **R4. Warn in the composer.** Before a person sends a chat message, the Hub checks it against the effective
   list. On a match it shows a warning and does not send. The person can edit the text. There is no "send
   anyway" (the relay would refuse it).
5. **R5. Agents.** A refused agent post returns the same code to the agent, so it can retry without the secret.
   Answer masking (`[redacted]`) stays for ask answers.
6. **R6. Same list everywhere.** Memory notes, ask answers, task-thread text and approval requests all use the
   effective list.

## Acceptance criteria

1. Posting `token = ghp_` followed by 36 letters to a channel returns 400 `secret_detected`, and nothing is
   stored.
2. The same text typed in the Hub composer shows the warning and is not sent.
3. A company pattern file adding `ACME-[0-9]{12}` makes a message containing `ACME-123456789012` refused on that
   relay only.
4. A company file that switches off a built-in pattern lets text matching only that pattern through on that
   relay; every other relay still refuses it.
5. A memory note with an `xoxb-` token is refused, and so is a chat post with one.
6. The fork has one pattern source file; no other pattern list exists in fork or relay code.

## Mechanism vs default

- Mechanism: the scan points, the company pattern file, the error code.
- Safety (on by default, a company may loosen it): the built-in list.

## Out of scope

- Scanning shared-thread copies ([PRD-RELAY-shared-thread-copy-limits](PRD-RELAY-shared-thread-copy-limits.md)).
- Secret storage and 1Password providers ([providers.md](../map/providers.md)).

## Open points

- Whether the composer check runs on the client or through a Hub server call (agent decision, pending approval: Hub server, so the
  list is never duplicated in the web bundle).

## Folds into

[map/safety-limits.md](../map/safety-limits.md), Secret scans.

## Sources

Relay `secretscan/`, `internal/hub/chat/`; fork `agents/handlers.ts:60-64`, `memory/files.ts:11-17`.
