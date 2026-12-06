// Banneret Hub: the environment a peer link's session belongs to. The linking side names itself in
// the redirect URI it registers (`PeerLinks.signIn`); the client id signs that URI, and the token
// exchange records it against the new session. Cross-workspace grants match this environment,
// never the one a request's `T3-Sender-Thread` header claims.
import { EnvironmentId } from "@t3tools/contracts";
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
 * Records which environment a new peer link session belongs to. A link that names none (an older
 * linking side, or one paired before this) binds on first use instead.
 */
export const bindPeerLinkEnvironment = Effect.fn("Banneret.bindPeerLinkEnvironment")(
  function* (
    sessionId: string,
    pending: { readonly peerLink: boolean; readonly redirectUri: string },
  ) {
    const environmentId = pending.peerLink ? linkEnvironmentOf(pending.redirectUri) : undefined;
    if (environmentId === undefined) return;
    const sql = yield* Effect.serviceOption(SqlClient.SqlClient);
    if (Option.isNone(sql)) {
      return yield* Effect.logWarning("No database to record a peer link's environment in.");
    }
    yield* ready(sql.value);
    yield* sql.value`INSERT OR REPLACE INTO banneret_peer_link_environments
      (session_id, environment_id) VALUES (${sessionId}, ${environmentId})`;
  },
  Effect.catch((cause) =>
    Effect.logWarning("Could not record a peer link's environment.", { cause }),
  ),
);

/**
 * The environment each link session is bound to: at pairing, or for a session paired before
 * binding existed, by the first sender environment it names (`bindOnFirstUse`).
 */
export const peerLinkEnvironments = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return {
    of: (sessionId: string) =>
      ready(sql).pipe(
        Effect.andThen(
          sql<{ readonly environment_id: string }>`SELECT environment_id
            FROM banneret_peer_link_environments WHERE session_id = ${sessionId}`,
        ),
        Effect.map((rows) =>
          rows[0] === undefined ? undefined : EnvironmentId.make(rows[0].environment_id),
        ),
      ),
    /**
     * Binds an unbound session to `environmentId` unless a concurrent request bound it first.
     * True when this call bound it.
     */
    bindOnFirstUse: (sessionId: string, environmentId: EnvironmentId) =>
      ready(sql).pipe(
        Effect.andThen(
          sql`INSERT INTO banneret_peer_link_environments (session_id, environment_id)
              VALUES (${sessionId}, ${environmentId})
              ON CONFLICT (session_id) DO NOTHING RETURNING session_id`,
        ),
        Effect.map((rows) => rows.length > 0),
      ),
  };
});
