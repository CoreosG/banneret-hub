# PRD-MEM — Encrypt memory copies with a recovery phrase

## Status

Draft, partly built: relay copy encryption, setup with a recovery phrase and restore are in the
[map](../map/memory-copies-and-knowledge.md#relay-copy). Encrypted Git copies and key rotation are not.
Agent decision based on the encryption follow-up and the private, personal opt-in
in [RELAY-05](../decisions/RELAY-05-opt-in-features-safety-on.md).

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
