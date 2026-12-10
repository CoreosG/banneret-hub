import { personDeviceIdentityUrl, type AuthSessionId } from "@t3tools/contracts";
import { verifyDpopProof } from "@t3tools/shared/dpop";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";

export const deviceIdentityTable = (sql: SqlClient.SqlClient) =>
  sql`CREATE TABLE IF NOT EXISTS banneret_person_device_keys (
    session_id TEXT PRIMARY KEY NOT NULL, thumbprint TEXT NOT NULL
  )`;

export const deviceIdentityChallenge = Effect.fn("BanneretPersonDevices.identityChallenge")(
  function* (sessionId: AuthSessionId) {
    const storage = (yield* Effect.serviceOption(SqlClient.SqlClient)).valueOrUndefined;
    const environment = (yield* Effect.serviceOption(ServerEnvironmentIdentity)).valueOrUndefined;
    if (!storage || !environment) return undefined;
    yield* deviceIdentityTable(storage);
    const [unbound] = yield* storage`SELECT 1 FROM auth_sessions AS s
    LEFT JOIN banneret_person_device_keys AS k ON k.session_id = s.session_id
    WHERE s.session_id = ${sessionId} AND s.revoked_at IS NULL
      AND s.proof_key_thumbprint IS NULL AND k.session_id IS NULL`;
    return unbound ? sessionId : undefined;
  },
);

// A bearer session adopts a key only once. The proof covers the exact session and server, so
// observing a key or copying another session's proof does not let a pairing claim that identity.
// Nothing is stored until the caller runs `adopt`.
export const proveDeviceIdentity = Effect.fn("BanneretPersonDevices.proveIdentity")(function* (
  sessionId: AuthSessionId,
  proof: string,
) {
  const sql = (yield* Effect.serviceOption(SqlClient.SqlClient)).valueOrUndefined;
  const environment = (yield* Effect.serviceOption(ServerEnvironmentIdentity)).valueOrUndefined;
  if (!sql || !environment || !(yield* deviceIdentityChallenge(sessionId))) return undefined;
  const url = personDeviceIdentityUrl(yield* environment.getEnvironmentId, sessionId);
  const verified = verifyDpopProof({
    proof,
    method: "POST",
    url,
    nowEpochSeconds: Math.floor((yield* Clock.currentTimeMillis) / 1000),
  });
  if (!verified.ok) return undefined;
  const { thumbprint } = verified;
  const adopt = sql`INSERT OR IGNORE INTO banneret_person_device_keys (session_id, thumbprint)
    SELECT session_id, ${thumbprint} FROM auth_sessions
    WHERE session_id = ${sessionId} AND revoked_at IS NULL AND proof_key_thumbprint IS NULL`;
  return { thumbprint, adopt: Effect.asVoid(adopt) };
});
