# Credentials for linked thread grants

An incoming link identifies the other Hub. A cross-workspace grant also needs a credential for
the exact calling thread. Links without a thread credential can still reach work started through
their own link.

Set `BANNERET_PEER_SENDER_KEYS_FILE` in the Hub service startup configuration to a protected JSON
file with `incoming` and `outgoing` arrays. Protect the file and process configuration from agents.
Restart the Hub after changing its bindings. Use a confidential transport for the link.

For each thread you intend to grant, generate a unique random 32-byte credential and base64url
encode it without padding. Enter the following bindings:

- At the **sending Hub**, add to `outgoing` the destination `environmentId`, the sender's
  `threadId`, and the encoded `credential`.
- At the **receiving Hub**, add to `incoming` the incoming link's `sessionId`, the same
  `threadId`, and `digest` as the base64url SHA-256 of the UTF-8 encoded credential string.
  Find the incoming session ID with `banneret thread cross-workspace list` on that machine.

Use an empty array for an unused direction. Then grant the thread through the incoming session
and follow the app's grant confirmation. The receiver checks the link credential and the
thread credential together. Rotating a link session requires a new incoming binding.
