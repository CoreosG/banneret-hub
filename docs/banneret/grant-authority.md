# Cross-workspace grant authority

The Hub's SQLite database is within reach of agents running under the Hub account. Cross-workspace
access requires a P-256 approval signed by a device the operator enrolled. A separate local service
holds the public keys and current approval revisions. Keep the service, keys, state and startup
configuration under an OS identity that the Hub and its agents cannot write as.

Routine agent work on confirmed Full-access links uses the existing device pairing and automatic
host signatures where required. Interrupting a running turn follows that path and respects its runtime
limits. Set up this companion for explicit cross-workspace grants.

## Prepare a Hub

1. Provision an authority account and private directory for this Hub's authority database and public
   key file. The Hub account must have no write permission for that directory or the service code.
   Give the two accounts a shared group for a separate socket directory. The authority account must
   own that directory, and the shared group may traverse it but cannot write there.
2. Run `node apps/server/src/banneret/grantAuthorityCompanion.ts <socket> <private-db> <public-keys>`
   from the installed checkout as the authority account. Use a restrictive umask such as `0007`,
   with the socket directory set to inherit the shared group. Start the Hub with
   `BANNERET_GRANT_AUTHORITY_SOCKET` set to that socket. Use a dedicated companion and database per Hub.
   For the background service, add `BANNERET_GRANT_AUTHORITY_SOCKET=<socket>` to `~/.banneret/service.env`
   and run `banneret service restart`. A variable set only in a terminal does not reach the service. The
   installer sets no socket, because the companion must run under its own account.
3. On the confirmed person's device, open **Settings → Environments → your machine → Cross-workspace
   access → Device approval key → Copy public key**. Add the public key from that person's device
   to the authority's public key file, one key per line. Install changes to the key file atomically.
   The companion re-reads the file on each approval and verification.

The signing key stays non-extractable in the browser's storage. Use a trusted browser origin over
HTTPS or loopback. Removing a public key invalidates the grants it signed. Clearing that browser's
storage creates a new key and requires enrollment again. Without a running authority, cross-workspace
grants are unavailable. Existing unsigned grants remain visible in Settings for review.

Use **Confirm** to acknowledge a revoked grant. When the journal says the revoke removed an active grant,
**Restore** signs a new approval for that revocation. Restoring from a mobile client uses the web app.

The companion commits each successful revoke to its own journal before answering. The saved grant proof
binds the request and its receipt to that companion's authority ID. The companion refuses any grant revision
at or below the last journal entry for that target, including after a Hub database rollback. A device
acknowledgement must name the exact journal entry and target.

A revoke made while the Hub holds no signed grant is journaled too, so an approval signed earlier cannot
apply afterwards. It names only the target, so it cannot be checked against an authority ID, and it never
offers a restore. The exception is the cleanup of an ended link on a Hub with no authority socket set: an
unsigned grant is deleted and nothing is left pending.

The companion also keeps a receipt of each signed answer it accepts. The Hub asks for it before it reports
a stored answer as confirmed.

When you update a Hub, restart its companion from the same checkout. A new Hub with an old companion fails
closed: repeated answers are not reported confirmed, and revokes with no signed grant stay pending until the
companion is updated.

If the companion is unavailable or the CLI points to another Hub's companion, the Hub removes access locally
and reports that the revoke is awaiting durable recording. The retry keeps the original proof and authority ID.
The Hub retries before verifying or creating a signed grant for that target. Durable protection starts when
the companion records the revoke. After an outage with Hub database tampering, reissue any revokes the
companion had yet to record.
