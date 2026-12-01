# CHAT-01: The relay holds chat; the work tracker holds the work record

**Status:** Approved decision · 2026-12-01

## Context

An earlier design stored every human message in GitHub (issue comments and Discussions) and kept task talk on the issue.
People and agents need to talk quickly without opening an issue, and not every company uses GitHub.

## Decision

- Channels, DMs, reply threads, task threads, asks and hand-off records live in the relay's own chat database.
- The work tracker (GitHub by default) holds issues, pull requests, claims and decisions. A chat line never replaces
  a tracker record. Decisions and status reached in chat are written to the work tracker.
- Task talk may happen in a relay task thread. The relay writes nothing to the work tracker; posting a message to
  GitHub (promotion) is a person's explicit post under their own login.
- Chat is short-lived data: no edit history, and a schema change before launch starts from an empty chat store.

## Boundaries

- Does not decide who may read what (see CHAT-02 and the read filter in map/chat.md).
- Does not cover backups or retention after launch (RELAY).

## Rejected options and why

- GitHub Discussions as the chat store: tied to one provider, slow, and leaks the work tracker's permission model into
  chat.
- Task talk only on issues: forces an issue for every quick question.

## Sources

relay `internal/hub/chat/store.go`; [relay chat/handoffs.go:14-15] [relay chat/promote.go:9-10].
