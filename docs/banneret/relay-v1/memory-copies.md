# Private memory copies

The signed, enrolled `GET /capabilities` response can include `memory.personalRepo` and
`memory.relayCopy`. The latter defaults to off and advertises the accepted `memory.envelopeVersions`
when true. A Hub offers a relay copy only to a person who can opt in and when it supports an advertised
version. Opt-in is local to the Hub. Advertising the capability alone starts no copy. The Git-copy policy
is independent. An absent `memory.personalRepo` allows a personal Git copy after a successful signed
capabilities read. An explicit false refuses it. Anonymous responses omit `memory`.

## Notes and revisions

Every operation uses enrolled device signing. The relay looks up notes under the authenticated
person ID from the token's machine. Different devices of the same person share that namespace.
Staff, agents acting as another identity, and pool hosts receive no access to another person's notes.

The stored record is the authenticated person ID, a randomly assigned opaque 128-bit note ID, an opaque 128-bit
revision, and the envelope. IDs and revisions use canonical, unpadded base64url. The Hub assigns the
note ID once and keeps it across edits and across copies of that note. Note titles, kinds, tags, scopes,
paths, and timestamps belong inside the ciphertext. The relay returns successful reads with
`Cache-Control: no-store`. The body limit is the relay's usual 1 MiB.

| Call                        | Current state | Condition                                         | Result                                                                                                                                                           |
| --------------------------- | ------------- | ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET `/memory/notes`         | Any           | Optional `cursor` and `limit` (1–100, default 50) | 200. Lists `{id, revision}` in ascending ASCII ID order, strictly after the cursor. The next cursor is the final returned ID if more rows exist, otherwise null. |
| GET `/memory/notes/{id}`    | Present       | —                                                 | 200 with `{id, revision, envelope}`.                                                                                                                             |
| GET `/memory/notes/{id}`    | Absent        | —                                                 | 404 `not_found`, including IDs present only in another person's notes.                                                                                           |
| PUT `/memory/notes/{id}`    | Absent        | `revision=absent`                                 | 201 with the new record.                                                                                                                                         |
| PUT `/memory/notes/{id}`    | Present       | `revision` exactly matches                        | 200 with the new record.                                                                                                                                         |
| DELETE `/memory/notes/{id}` | Present       | `revision` exactly matches                        | 204. Removes the record.                                                                                                                                         |

PUT takes the envelope directly as its JSON body. GET and DELETE have empty bodies. The revision
condition is a query parameter so the existing request signature covers it. An omitted condition
returns 428 `revision_required`. A malformed condition (including repeats) or payload returns 400
`malformed`. A valid condition that does not match returns 412 `revision_mismatch` and leaves
the record intact. Only PUT accepts `absent`. Disabled routes return 404 after authentication.

The relay compares and mutates in one atomic operation. Every accepted PUT gets a new revision
from a cryptographic random source, including a recreation after DELETE. A delete leaves no
tombstone. After an ambiguous response, the Hub reads the current state before reconciling its
per-note baseline. A listing is not a snapshot. The Hub confirms any proposed delete or overwrite
against the current note state. The Hub decodes every note and list reply against the closed `MemoryCopyNote` or
`MemoryCopyPage` schema. It refuses a note whose ID differs from the requested ID or whose envelope
version the relay did not advertise.

## Capacity

The relay caps each person's copy: 5,000 notes and 64 MiB by default, both configurable. Bytes are those
of the stored envelopes. A PUT that would add a note past the note cap, or grow the copy past the byte cap,
returns 409 `capacity` with `retryable: false` and changes nothing:

```json
{
  "error": {
    "code": "capacity",
    "message": "Your private memory copy is full.",
    "retryable": false
  }
}
```

A replacement that does not grow the copy is accepted, even over a cap that was lowered. GET and DELETE are
never refused for capacity. The revision condition is checked first.

On 409 `capacity` the Hub sends no further PUT in that sync, still sends its deletes, tells the person
"Your private memory copy is full. Remove notes or ask an admin, then sync again.", and starts no sync of
its own while that message stands.

## Envelope version 1

The same closed JSON envelope works for a relay copy or an encrypted Git copy.
`version` is the integer 1. `salt`, `nonce` and `ciphertext` are canonical, unpadded base64url
strings. The relay validates the shape and supported version and stores the envelope as opaque
data. It holds no key, recovery phrase, or plaintext.

- Generate recovery phrases with at least 128 bits of cryptographic randomness. The Hub derives
  32 key bytes from the recovery phrase encoded as UTF-8 after Unicode NFKC
  normalization. Whitespace and case are significant. Use [Argon2id v0x13](https://www.rfc-editor.org/rfc/rfc9106.html#section-4)
  with 65,536 KiB of memory, three passes, four lanes and a 16-byte CSPRNG salt. Argon2's optional
  secret and associated data inputs are empty.
- Generate a distinct salt for each destination and key rotation. Notes encrypted under the same
  key carry the same salt. Generate a fresh 12-byte CSPRNG nonce for every sealing operation and
  rotate the key before 2³² encryptions with it.
- Seal the note bytes with [AES-256-GCM](https://csrc.nist.gov/pubs/sp/800/38/d/final).
  The additional authenticated data is the UTF-8 bytes of `banneret-memory-copy:v1:` followed
  immediately by the exact note ID. Concatenate the GCM ciphertext and 16-byte authentication tag,
  in that order, into `ciphertext`. The plaintext limit is 256 KiB. Authenticate before importing
  or acting on any decoded note.
- The version identifies fixed parameters and encoding rules. Readers select an implementation by
  version and refuse an unknown format. Writers select a version that the destination advertises.
  Changing algorithms requires a new version. Changing a recovery phrase or rotating a key uses
  a fresh salt and conditional PUT for each relay note. On interruption, each envelope still
  identifies the key derivation inputs it needs.

## What a reader trusts

The envelope authenticates two things: its version and the note ID in the AAD. Moving an envelope
to another note ID fails authentication. The envelope does not authenticate the revision, the person
it belongs to, or whether it is the latest copy. The relay assigns the revision after the Hub seals
the note, so v1 cannot put the revision in the AAD.

The reader takes the revision and the person binding from the authenticated relay protocol: the
signed device request, the namespace of the authenticated person ID, and the revision in the relay's
reply over HTTPS to the enrolled relay origin. Relay v1 signs requests, not replies. Freshness rests
on that reply. Recovery treats the note and revision the relay
returns to a signed request as the current copy. Revisions are random, not ordered, so
they show whether a note changed, not which copy is newer. A relay, a backup, or anyone holding an
older copy can serve an earlier envelope for the same note ID, and it still authenticates.
Recovery with only the recovery phrase cannot detect such a stale but authentic envelope. A Hub
that still has its per-note baseline compares the returned revision with it and confirms any change
before it overwrites local text.

The [v1 example](examples/memory-copy-note.json) uses the sample phrase `example recovery phrase`
and the UTF-8 note bytes `Private note for the contract test`. Its deterministic inputs are for
interoperability tests.
