# PRD-SAFE: Secret scan on chat, with one shared pattern list

## Status

Approved PRD · 2026-12-01. Built. The relay contract and server-side scan, the Hub's composer warning, and the
Hub's use of the effective list for memory notes, ask answers, task-thread text and approval requests ship.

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
7. **R7. Nothing disappears.** A match in a thread record masks the matching part and keeps the rest. The
   reader and the sender are told that something was masked or withheld.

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

## Settled points

- The composer check runs through a Hub server call, so the list is never duplicated in the web bundle.
- Agent decision, pending review: acceptance criterion 6 covers the list behind the chat, memory and approval
  scans; T3's own log and feedback redactors and setup sync's credential check stay separate.
- Agent decision, pending review: ids in a thread item are stored as written, even when a pattern matches one.
- Agent decision, pending review: while a company's patterns are unavailable, the thread stores a "could not
  check" notice under its own id, so content stored earlier is not overwritten.
- Agent decision, pending review: an MCP app view that matches is replaced by a withheld notice with none of
  the app's permissions.
- Agent decision, pending review: tool activity shows only the `[redacted]` marks, with no added line.
- Agent decision, pending review: a message sent to a thread is stored masked, and the original is held in
  memory only (the last 200 masked messages), so the agent gets it as sent. Nothing new is kept on disk.
- Agent decision, pending review: a message still undelivered when the Hub restarts reaches the agent masked;
  if nothing of it is left, its turn fails and says to send it again.
- Agent decision, pending review: a guest's waiting message, the history handed to another provider, a
  provider's goal, a run's structured result and an answer waiting in the effect outbox are stored masked too.
  The originals are held in memory only, 200 of each kind.
- Agent decision, pending review: after a restart, guest messages, handed-over history and goals are delivered
  as stored. A run's result that was masked is not returned at all, because a program would read the mask as
  data.
- Agent decision, pending review: the person who approves a guest's message sees it masked, and the agent gets
  it as the guest wrote it.
- Agent decision, pending review: an agent that is handed another agent's delegated-task result gets the
  masked result.
- Agent decision, pending review: while a company's patterns are unavailable, a record other than a thread
  item keeps the text already stored for it, so nothing is overwritten by the notice. A rename made then is
  not stored, and a new thread's title is the notice.

## Open points

None.

## Folds into

[map/safety-limits.md](../map/safety-limits.md), Secret scans.

## Sources

Relay `secretscan/`, `internal/hub/chat/`; fork `agents/handlers.ts:60-64`, `memory/files.ts:11-17`.
