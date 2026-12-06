// Banneret Hub: the link sessions that came from a pairing handshake, each with the environment the
// peer claimed in it (the linking side puts it in the redirect URI its client id signs). Nothing
// proves the peer owns that environment, so it is a label for finding a link, never authority:
// grants name the link session a person here approved. A session no handshake recorded, whatever
// its name, is neither listed nor granted.
import { AuthMcpTokenError, EnvironmentId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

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

/**
 * Records a new peer link session as one a pairing handshake issued, with the environment its
 * redirect claims, if any. A failed write fails the pairing, so every link paired here can be
 * listed and granted. A server without a database (some test wiring) skips it.
 */
export const bindPeerLinkEnvironment = Effect.fn("Banneret.bindPeerLinkEnvironment")(function* (
  sessionId: string,
  pending: { readonly peerLink: boolean; readonly redirectUri: string },
) {
  if (!pending.peerLink) return;
  const environmentId = linkEnvironmentOf(pending.redirectUri) ?? null;
  const sql = yield* Effect.serviceOption(SqlClient.SqlClient);
  if (Option.isNone(sql)) {
    return yield* Effect.logWarning("No database to record a peer link in.");
  }
  const pairedAt = DateTime.formatIso(yield* DateTime.now);
  yield* ready(sql.value).pipe(
    Effect.andThen(
      sql.value`INSERT OR REPLACE INTO banneret_peer_link_sessions
        (session_id, environment_id, paired_at) VALUES (${sessionId}, ${environmentId}, ${pairedAt})`,
    ),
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
}

interface LinkRow {
  readonly session_id: string;
  readonly client_label: string | null;
  readonly environment_id: string | null;
  readonly paired_at: string;
}

const toLinkSession = (row: LinkRow): LinkSession => ({
  linkId: row.session_id,
  label: row.client_label,
  environmentId: row.environment_id === null ? null : EnvironmentId.make(row.environment_id),
  pairedAt: row.paired_at,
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
      if (linkIds.length === 0) return new Map<string, LinkSession>();
      const rows =
        yield* sql<LinkRow>`SELECT s.session_id, s.client_label, e.environment_id, e.paired_at
           FROM auth_sessions s
           JOIN banneret_peer_link_sessions e ON e.session_id = s.session_id
           WHERE ${sql.in("s.session_id", linkIds)}`;
      return new Map(rows.map((row) => [row.session_id, toLinkSession(row)]));
    }),
  };
});
