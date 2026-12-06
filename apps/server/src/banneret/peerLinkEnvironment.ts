// Banneret Hub: the environment each peer link session named when it was paired (the linking side
// puts it in the redirect URI its client id signs). A label for finding a link, never authority:
// grants name the link session a person here approved.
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
  sql`CREATE TABLE IF NOT EXISTS banneret_peer_link_environments (
    session_id TEXT PRIMARY KEY NOT NULL,
    environment_id TEXT NOT NULL
  )`;

/**
 * Records the environment a new peer link session names. A failed write fails the pairing, so
 * every link paired here can be found by its environment. A server without a database (some test
 * wiring) skips it: the label is never authority, and such a link is still granted by `--link`.
 */
export const bindPeerLinkEnvironment = Effect.fn("Banneret.bindPeerLinkEnvironment")(function* (
  sessionId: string,
  pending: { readonly peerLink: boolean; readonly redirectUri: string },
) {
  const environmentId = pending.peerLink ? linkEnvironmentOf(pending.redirectUri) : undefined;
  if (environmentId === undefined) return;
  const sql = yield* Effect.serviceOption(SqlClient.SqlClient);
  if (Option.isNone(sql)) {
    return yield* Effect.logWarning("No database to record a peer link's environment in.");
  }
  yield* ready(sql.value).pipe(
    Effect.andThen(
      sql.value`INSERT OR REPLACE INTO banneret_peer_link_environments
        (session_id, environment_id) VALUES (${sessionId}, ${environmentId})`,
    ),
    Effect.catch((cause) =>
      Effect.logError("Could not record a peer link's environment.", { cause }).pipe(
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

/** A link session here, as a person picks one to grant. */
export interface LinkSession {
  readonly linkId: string;
  readonly label: string | null;
  /** The environment it said it comes from when it was paired; null for older links. */
  readonly environmentId: EnvironmentId | null;
}

interface LinkRow {
  readonly session_id: string;
  readonly client_label: string | null;
  readonly environment_id: string | null;
}

const toLinkSession = (row: LinkRow): LinkSession => ({
  linkId: row.session_id,
  label: row.client_label,
  environmentId: row.environment_id === null ? null : EnvironmentId.make(row.environment_id),
});

/**
 * Link sessions on this machine. A live session paired before environments were recorded has no
 * row of its own, so it is listed by its `T3 Code · ` client label, which only names it.
 */
export const linkSessions = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const live = Effect.fn("Banneret.liveLinkSessions")(function* (only: {
    readonly environmentId?: EnvironmentId;
    readonly linkId?: string;
  }) {
    yield* ready(sql);
    const now = DateTime.formatIso(yield* DateTime.now);
    const rows = yield* sql<LinkRow>`SELECT s.session_id, s.client_label, e.environment_id
         FROM auth_sessions s
         LEFT JOIN banneret_peer_link_environments e ON e.session_id = s.session_id
         WHERE s.revoked_at IS NULL AND s.expires_at > ${now}
           AND (e.session_id IS NOT NULL OR s.client_label LIKE 'T3 Code · %')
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
    /** Labels for links named in grants, live or not. */
    labels: Effect.fn("Banneret.linkSessionLabels")(function* (linkIds: ReadonlyArray<string>) {
      yield* ready(sql);
      if (linkIds.length === 0) return new Map<string, LinkSession>();
      const rows = yield* sql<LinkRow>`SELECT s.session_id, s.client_label, e.environment_id
           FROM auth_sessions s
           LEFT JOIN banneret_peer_link_environments e ON e.session_id = s.session_id
           WHERE ${sql.in("s.session_id", linkIds)}`;
      return new Map(rows.map((row) => [row.session_id, toLinkSession(row)]));
    }),
  };
});
