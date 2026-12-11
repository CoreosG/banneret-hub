// Banneret Hub: link sessions that came from a pairing handshake, with the environment the peer claimed
// in it. Nothing proves the peer owns that environment, so it is a label for finding a link, never
// authority: grants name the link session a person approved. A session no handshake recorded is neither
// listed nor granted.
import { AuthMcpTokenError, AuthSettingsWriteScope, EnvironmentId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { linkOrchestratorKeyOf, verifiedPairingKey } from "./linkedOrchestratorProof.ts";
import { resolveWorkspacePolicy } from "./workspacePolicy.ts";

/** Nothing ever listens there: the code comes back in the response. */
const LINK_REDIRECT = new URL("http://127.0.0.1/t3code-peer-link");
const decodeEnvironmentId = Schema.decodeUnknownOption(EnvironmentId);

/** The environment a link's redirect URI names, if it names one. */
export const linkEnvironmentOf = (redirectUri: string) => {
  const url = URL.parse(redirectUri);
  if (url === null || url.origin !== LINK_REDIRECT.origin) return undefined;
  if (url.pathname !== LINK_REDIRECT.pathname) return undefined;
  return Option.getOrUndefined(decodeEnvironmentId(url.searchParams.get("environment")));
};

const ready = (sql: SqlClient.SqlClient) =>
  sql`CREATE TABLE IF NOT EXISTS banneret_peer_link_sessions (
    session_id TEXT PRIMARY KEY NOT NULL,
    environment_id TEXT,
    paired_at TEXT NOT NULL
  )`;

/** The key a pairing named. Nothing proves the peer holds it, so it only counts where no policy asks. */
const readyOrchestratorKeys = (sql: SqlClient.SqlClient) =>
  sql`CREATE TABLE IF NOT EXISTS banneret_peer_link_orchestrator_keys (
    session_id TEXT PRIMARY KEY NOT NULL, public_key TEXT NOT NULL
  )`;

/** The key a pairing proved it holds. Device confirmation trusts only these. */
const readyVerifiedKeys = (sql: SqlClient.SqlClient) =>
  sql`CREATE TABLE IF NOT EXISTS banneret_verified_peer_link_keys (
    session_id TEXT PRIMARY KEY NOT NULL, public_key TEXT NOT NULL, challenge TEXT NOT NULL UNIQUE
  )`;

/** Restore the registry entry for a live, verified peer bearer issued before pairings recorded it. */
export const restorePeerLinkRegistration = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  sessionId: string,
) {
  const registered =
    yield* sql`SELECT 1 FROM banneret_peer_link_sessions WHERE session_id = ${sessionId}`;
  if (registered.length !== 0) return;
  yield* sql`INSERT OR IGNORE INTO banneret_peer_link_sessions (session_id, environment_id, paired_at)
    SELECT session_id, NULL, issued_at FROM auth_sessions
    WHERE session_id = ${sessionId} AND revoked_at IS NULL`;
});

export const preparePeerLinkRegistry = ready;

export const isLiveIncomingPeer = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  sessionId: string,
) {
  const now = DateTime.formatIso(yield* DateTime.now);
  const rows = yield* sql`SELECT 1 FROM banneret_peer_link_sessions AS p
    JOIN auth_sessions AS s ON s.session_id = p.session_id
    WHERE p.session_id = ${sessionId} AND s.revoked_at IS NULL AND s.expires_at > ${now}`;
  return rows.length !== 0;
});

/**
 * Records a new peer link session as one a pairing handshake issued, with the environment its
 * redirect claims, if any. A failed write fails the pairing, so every link paired here can be
 * listed and granted. A server without a database (some test wiring) skips it.
 */
export const bindPeerLinkEnvironment = Effect.fn("Banneret.bindPeerLinkEnvironment")(function* (
  sessionId: string,
  pending: {
    readonly peerLink: boolean;
    readonly redirectUri: string;
    readonly resource?: string;
    readonly codeChallenge?: string;
  },
  /** The PKCE verifier and this environment's id, which a proof of the peer's key has to name. */
  proof?: { readonly verifier: string; readonly audience: EnvironmentId },
) {
  if (!pending.peerLink) return;
  const environmentId = linkEnvironmentOf(pending.redirectUri) ?? null;
  const sql = yield* Effect.serviceOption(SqlClient.SqlClient);
  if (Option.isNone(sql)) {
    return yield* Effect.logWarning("No database to record a peer link in.");
  }
  const pairedAt = DateTime.formatIso(yield* DateTime.now);
  const db = sql.value;
  const key = linkOrchestratorKeyOf(pending.redirectUri);
  const proven =
    environmentId &&
    verifiedPairingKey(
      pending.redirectUri,
      environmentId,
      pending.resource,
      pending.codeChallenge,
      proof?.verifier,
      proof?.audience,
    );
  yield* db
    .withTransaction(
      Effect.gen(function* () {
        yield* ready(db);
        yield* db`INSERT OR REPLACE INTO banneret_peer_link_sessions
      (session_id, environment_id, paired_at) VALUES (${sessionId}, ${environmentId}, ${pairedAt})`;
        if (key !== undefined && environmentId !== null) {
          yield* readyOrchestratorKeys(db);
          yield* db`INSERT INTO banneret_peer_link_orchestrator_keys
        (session_id, public_key) VALUES (${sessionId}, ${key})`;
        }
        if (proven && pending.codeChallenge) {
          yield* readyVerifiedKeys(db);
          yield* db`INSERT INTO banneret_verified_peer_link_keys
        (session_id, public_key, challenge) VALUES (${sessionId}, ${proven}, ${pending.codeChallenge})
        ON CONFLICT(challenge) DO NOTHING`;
        }
      }),
    )
    .pipe(
      Effect.catch((cause) =>
        Effect.logError("Could not record a peer link.", { cause }).pipe(
          Effect.andThen(
            Effect.fail(
              new AuthMcpTokenError({
                error: "invalid_grant",
                error_description: "The link could not be recorded. Try linking again.",
              }),
            ),
          ),
        ),
      ),
    );
});

/** This machine's own link to another environment: it calls that one, so no grant goes on it. */
export interface OutgoingLink {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}

/** A link session here, as a person picks one to grant. */
export interface LinkSession {
  readonly linkId: string;
  readonly label: string | null;
  /** The environment the peer claimed when it paired, which nothing verifies; null when it claimed none. */
  readonly environmentId: EnvironmentId | null;
  /** When the pairing handshake issued it. */
  readonly pairedAt: string;
  readonly publicKey?: string;
}

interface LinkRow {
  readonly session_id: string;
  readonly client_label: string | null;
  readonly environment_id: string | null;
  readonly paired_at: string;
  readonly public_key?: string | null;
}

const toLinkSession = (row: LinkRow): LinkSession => ({
  linkId: row.session_id,
  label: row.client_label,
  environmentId: row.environment_id === null ? null : EnvironmentId.make(row.environment_id),
  pairedAt: row.paired_at,
  ...(row.public_key && { publicKey: row.public_key }),
});

/**
 * Link sessions on this machine: those a pairing handshake issued, which is what the record says.
 * A session's name never makes it one.
 */
export const linkSessions = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const live = Effect.fn("Banneret.liveLinkSessions")(function* (only: {
    readonly environmentId?: EnvironmentId;
    readonly linkId?: string;
  }) {
    yield* ready(sql);
    const now = DateTime.formatIso(yield* DateTime.now);
    const rows =
      yield* sql<LinkRow>`SELECT s.session_id, s.client_label, e.environment_id, e.paired_at
         FROM auth_sessions s
         JOIN banneret_peer_link_sessions e ON e.session_id = s.session_id
         WHERE s.revoked_at IS NULL AND s.expires_at > ${now}
           ${only.environmentId === undefined ? sql`` : sql`AND e.environment_id = ${only.environmentId}`}
           ${only.linkId === undefined ? sql`` : sql`AND s.session_id = ${only.linkId}`}
         ORDER BY s.issued_at DESC`;
    return rows.map(toLinkSession);
  });
  return {
    all: live({}),
    /** The live links that said they come from `environmentId`. */
    from: (environmentId: EnvironmentId) => live({ environmentId }),
    live: (linkId: string) => live({ linkId }).pipe(Effect.map((rows) => rows[0])),
    /** The links this machine made to other environments. They are not sessions here. */
    outgoing: sql<{ readonly environment_id: string; readonly label: string }>`
      SELECT environment_id, label FROM peer_environment_links ORDER BY label, environment_id`.pipe(
      Effect.map((rows) =>
        rows.map((row): OutgoingLink => ({
          environmentId: EnvironmentId.make(row.environment_id),
          label: row.label,
        })),
      ),
    ),
    /** Labels for links named in grants, live or not. */
    labels: Effect.fn("Banneret.linkSessionLabels")(function* (linkIds: ReadonlyArray<string>) {
      yield* ready(sql);
      yield* readyOrchestratorKeys(sql);
      if (linkIds.length === 0) return new Map<string, LinkSession>();
      const rows =
        yield* sql<LinkRow>`SELECT s.session_id, s.client_label, e.environment_id, e.paired_at, k.public_key
           FROM auth_sessions s
           JOIN banneret_peer_link_sessions e ON e.session_id = s.session_id
           LEFT JOIN banneret_peer_link_orchestrator_keys k ON k.session_id = s.session_id
           WHERE ${sql.in("s.session_id", linkIds)}`;
      return new Map(rows.map((row) => [row.session_id, toLinkSession(row)]));
    }),
  };
});

export const recordVerifiedPeerKey = Effect.fn("Banneret.recordVerifiedPeerKey")(function* (
  sessionId: string,
  key: string,
  challenge: string,
) {
  const sql = (yield* Effect.serviceOption(SqlClient.SqlClient)).valueOrUndefined;
  if (!sql) return false;
  yield* readyVerifiedKeys(sql);
  yield* sql`INSERT INTO banneret_verified_peer_link_keys (session_id, public_key, challenge)
    VALUES (${sessionId}, ${key}, ${challenge}) ON CONFLICT DO NOTHING`;
  const rows = yield* sql`SELECT 1 FROM banneret_verified_peer_link_keys
    WHERE session_id = ${sessionId} AND public_key = ${key}`;
  return rows.length !== 0;
});

export const hasVerifiedIncomingPeer = Effect.fn("Banneret.hasVerifiedIncomingPeer")(function* (
  environmentId: EnvironmentId,
  key: string,
) {
  const sql = (yield* Effect.serviceOption(SqlClient.SqlClient)).valueOrUndefined;
  if (!sql) return false;
  yield* ready(sql);
  yield* readyVerifiedKeys(sql);
  const rows = yield* sql`SELECT 1 FROM banneret_verified_peer_link_keys AS k
    JOIN banneret_peer_link_sessions AS l ON l.session_id = k.session_id
    WHERE l.environment_id = ${environmentId} AND k.public_key = ${key} LIMIT 1`;
  return rows.length !== 0;
});

/** The keys the pairing of this exact link session proved its peer holds. */
export const verifiedKeysOfSession = Effect.fn("Banneret.verifiedKeysOfSession")(function* (
  sessionId: string,
) {
  const sql = (yield* Effect.serviceOption(SqlClient.SqlClient)).valueOrUndefined;
  if (!sql) return [];
  yield* readyVerifiedKeys(sql);
  const rows = yield* sql<{ readonly public_key: string }>`
    SELECT public_key FROM banneret_verified_peer_link_keys WHERE session_id = ${sessionId}`;
  return rows.map((row) => row.public_key);
});

/** Historical thread ownership requires a key proved by the exact pairing. */
export const hasVerifiedPeerKey = Effect.fn("Banneret.hasVerifiedPeerKey")(function* (id: string) {
  const sql = (yield* Effect.serviceOption(SqlClient.SqlClient)).valueOrUndefined;
  if (!sql) return false;
  yield* readyVerifiedKeys(sql);
  const rows = yield* sql`SELECT 1 FROM banneret_verified_peer_link_keys WHERE session_id = ${id}`;
  return rows.length !== 0;
});

/** Live incoming pairings and their optional server signing key: the proven one under device confirmation. */
export const linkedOrchestratorDevices = Effect.fn("Banneret.linkedOrchestratorDevices")(function* (
  sessionId?: string,
) {
  const sql = Option.getOrUndefined(yield* Effect.serviceOption(SqlClient.SqlClient));
  if (!sql) return [];
  yield* ready(sql);
  yield* readyOrchestratorKeys(sql);
  yield* readyVerifiedKeys(sql);
  const now = DateTime.formatIso(yield* DateTime.now);
  const rows = yield* sql<
    LinkRow & {
      readonly public_key: string | null;
      readonly proven_key: string | null;
      readonly scopes: string;
    }
  >`
    SELECT s.session_id, s.client_label, e.environment_id, e.paired_at, k.public_key,
      v.public_key AS proven_key, s.scopes
    FROM auth_sessions s
    JOIN banneret_peer_link_sessions e ON e.session_id = s.session_id
    LEFT JOIN banneret_peer_link_orchestrator_keys k ON k.session_id = s.session_id
    LEFT JOIN banneret_verified_peer_link_keys v ON v.session_id = s.session_id
    WHERE s.revoked_at IS NULL AND s.expires_at > ${now}
      ${sessionId === undefined ? sql`` : sql`AND s.session_id = ${sessionId}`}
  `;
  return yield* Effect.forEach(rows, (row) =>
    Effect.map(
      resolveWorkspacePolicy("deviceConfirmation", { sessionId: row.session_id }),
      (proofRequired) => ({
        sessionId: row.session_id,
        label: row.client_label ?? "Linked device",
        environmentId: row.environment_id === null ? null : EnvironmentId.make(row.environment_id),
        publicKey: proofRequired ? row.proven_key : row.public_key,
        fullAccess: row.scopes.includes(JSON.stringify(AuthSettingsWriteScope)),
      }),
    ),
  );
});
