# Cross-workspace grant authority

The Hub's SQLite database is within reach of agents running under the Hub account. Cross-workspace
access requires a P-256 approval signed by a device the operator enrolled. A separate local service
holds the public keys and current approval revisions. Keep the service, keys, state and startup
configuration under an OS identity that the Hub and its agents cannot write as.

Routine agent work on confirmed Full-access links uses the existing device pairing and automatic
host signatures where required. Set up this companion for explicit cross-workspace grants.

## Prepare a Hub

1. Provision an authority account and private directory for this Hub's authority database and public
   key file. The Hub account must have no write permission for that directory or the service code.
   Give the two accounts a shared group for a separate socket directory. The authority account must
   own that directory, and the shared group may traverse it but cannot write there.
2. Run `node apps/server/src/banneret/grantAuthorityCompanion.ts <socket> <private-db> <public-keys>`
   from the installed checkout as the authority account. Use a restrictive umask such as `0007`,
   with the socket directory set to inherit the shared group. Start the Hub with
   `BANNERET_GRANT_AUTHORITY_SOCKET` set to that socket. Use a dedicated companion and database per Hub.
3. On the confirmed person's device, open **Settings → Environments → your machine → Cross-workspace
   access → Device approval key → Copy public key**. Add the public key from that person's device
   to the authority's public key file, one key per line. Install changes to the key file atomically.
   The companion re-reads the file on each approval and verification.

The signing key stays non-extractable in the browser's storage. Use a trusted browser origin over
HTTPS or loopback. Removing a public key invalidates the grants it signed. Clearing that browser's
storage creates a new key and requires enrollment again. Without a running authority, cross-workspace
grants are unavailable. Existing unsigned grants remain visible in Settings for review.

Use **Confirm** to acknowledge a revoked grant or **Restore** to sign a new grant. Restoring from a
mobile client uses the web app. The CLI can always ask for a grant or remove an existing grant.

The companion commits each successful revoke to its own journal before answering. It refuses
any grant revision at or below the last journal entry for that target, including after a Hub
database rollback. A device acknowledgement must name the exact journal entry and target.

If the authority is down, the Hub removes access locally and reports that the revoke is awaiting
durable recording. The Hub retries it before verifying or creating a signed grant for that
target. Durable protection starts when the companion records it. After an outage with Hub database
tampering, reissue any revokes the companion had yet to record.
