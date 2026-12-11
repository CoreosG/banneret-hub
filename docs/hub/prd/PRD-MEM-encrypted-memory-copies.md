# PRD-MEM — Encrypt memory copies with a recovery phrase

## Status

Draft, partly built: relay copy encryption, setup with a recovery phrase and restore are in the
[map](../map/memory-copies-and-knowledge.md#relay-copy). The
[encrypted Git copy](../map/memory-copies-and-knowledge.md#encrypted-git-copy), its key rotation and its
settings controls are built. Open: rotating the relay copy's key.
Agent decision based on the encryption follow-up and the private, personal opt-in
in [RELAY-05](../decisions/RELAY-05-opt-in-features-safety-on.md).

- Agent decision, pending review: the Git copy has its own recovery phrase and key, separate from the relay copy's, one per repository.
- Agent decision, pending review: encrypting an existing copy keeps its history; nothing is ever force-pushed, so old plaintext commits stay until the person replaces the repository.
- Agent decision, pending review: once a copy is encrypted, only turning the Git copy off lets that store write plaintext again.
- Agent decision, pending review: no separate feature flag; a copy is encrypted only after a person sets up a phrase.
- Agent decision, pending review: rotation covers the Git copy only; relay copy rotation waits for its own design.
- Agent decision, pending review: saving a repository address syncs at once, so the row can say whether the
  repository is already encrypted.
- Agent decision, pending review: when the relay says a person's copy is full, the Hub stops sending notes and
  syncs again only when the person asks. A replacement that does not grow the copy is still accepted by the relay.

## Requirements

1. Encrypt every relay copy on the Hub before upload. The relay accepts only a negotiated,
   versioned ciphertext envelope.
2. Offer the same envelope for an encrypted Git copy. State the actual encryption status
   before enabling a destination. Keep the Git remote privacy check.
3. Let the person restore a copy on another machine using their recovery phrase. Keep the phrase
   out of the copy and let the local store work independently of recovery or sync.
4. Send only opaque note IDs, revisions and ciphertext envelopes to the relay. Keep note content
   and attributes inside the ciphertext.

## Acceptance criteria

1. A captured relay request and the corresponding stored record contain no note plaintext or
   recovery phrase.
2. The same phrase restores the note on another machine. A wrong phrase or changed ciphertext
   fails without importing or overwriting a note.
3. The Hub never sends a plaintext fallback when a destination cannot accept a supported encrypted format.

## Folds into

[Memory copies and knowledge search](../map/memory-copies-and-knowledge.md).
