import { type EnvironmentId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { linkedOrchestratorDevices } from "./peerLinkEnvironment.ts";
import { deviceIdentityTable } from "./personDeviceIdentity.ts";
import { type PersonDeviceRecord } from "./personDeviceStore.ts";

const devicePrefix = "device:";
const peerIdentity = (environmentId: string, key: string) => `host:${environmentId}:${key}`;

export const confirmationIdentities = Effect.fn("BanneretOwnerConfirmation.identities")(
  function* () {
    const sql = (yield* Effect.serviceOption(SqlClient.SqlClient)).valueOrUndefined;
    if (!sql) return [];
    const now = DateTime.formatIso(yield* DateTime.now);
    yield* deviceIdentityTable(sql);
    const devices = yield* sql<{
      session_id: string;
      proof_key_thumbprint: string;
      expires_at: string;
    }>`
    SELECT s.session_id, COALESCE(s.proof_key_thumbprint, k.thumbprint) AS proof_key_thumbprint, s.expires_at
      FROM auth_sessions AS s LEFT JOIN banneret_person_device_keys AS k ON k.session_id = s.session_id
    WHERE s.subject IN ('one-time-token', 'cloud-connect') AND s.revoked_at IS NULL
      AND s.client_device_type <> 'bot' AND (s.proof_key_thumbprint IS NOT NULL OR k.thumbprint IS NOT NULL)`;
    const links = yield* linkedOrchestratorDevices();
    return [
      ...devices.map((row) => ({
        sessionId: row.session_id,
        identity: devicePrefix + row.proof_key_thumbprint,
        active: row.expires_at > now,
        host: null,
      })),
      ...links.flatMap((link) => {
        if (!link.fullAccess || !link.environmentId || !link.publicKey) return [];
        return [
          {
            sessionId: link.sessionId,
            identity: peerIdentity(link.environmentId, link.publicKey),
            active: true,
            host: { environmentId: link.environmentId, key: link.publicKey },
          },
        ];
      }),
    ];
  },
);

type Identity = Effect.Success<ReturnType<typeof confirmationIdentities>>[number];

export const confirmedPeerIdentity = (
  rows: ReadonlyArray<Identity>,
  state: PersonDeviceRecord,
  environmentId: EnvironmentId,
  sessionId?: string,
  publicKey?: string,
) =>
  rows.find(
    (row) =>
      row.host?.environmentId === environmentId &&
      (sessionId === undefined || row.sessionId === sessionId) &&
      (publicKey === undefined || row.host?.key === publicKey) &&
      state.confirmed.includes(row.sessionId),
  )?.host?.key;

export function ownerConfirmationClaims(
  rows: ReadonlyArray<Identity>,
  state: PersonDeviceRecord,
  localHost: string,
) {
  const confirmed = new Set(state.confirmed);
  const denied = new Set(state.denied);
  const claims = new Map<string, string>();
  for (const row of rows) {
    if (!confirmed.has(row.sessionId) || denied.has(row.identity)) continue;
    const origin = state.applied?.[row.sessionId];
    if (!origin || !claims.has(row.identity)) claims.set(row.identity, origin ?? localHost);
  }
  return [...claims].map(([identity, host]) => ({ identity, host }));
}

export function applyOwnerConfirmations(
  state: PersonDeviceRecord,
  rows: ReadonlyArray<Identity>,
  identities: ReadonlyMap<string, string>,
  revision: string,
): PersonDeviceRecord | undefined {
  const confirmed = new Set(state.confirmed);
  const denied = new Set(state.denied);
  const matches = rows.flatMap((row) => {
    const host = identities.get(row.identity);
    return row.active && host && !confirmed.has(row.sessionId) && !denied.has(row.identity)
      ? [{ sessionId: row.sessionId, host }]
      : [];
  });
  if (matches.length === 0) return undefined;
  const added = new Set(matches.map((row) => row.sessionId));
  const first = state.first;
  return {
    ...state,
    confirmed: [...confirmed, ...added],
    applied: {
      ...state.applied,
      ...Object.fromEntries(matches.map(({ sessionId, host }) => [sessionId, host])),
    },
    first: first?.kind === "pending" && added.has(first.sessionId) ? null : first,
    revision,
  };
}
