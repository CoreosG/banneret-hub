// oxlint-disable effecttsgo/node-builtin-import -- A revision notifies local clients of signed decisions applied here.
import * as NodeCrypto from "node:crypto";
import {
  AuthAccessWriteScope,
  OwnerConfirmation,
  PersonDeviceError,
  ownerConfirmationUrl,
  type EnvironmentId,
  type SignedOwnerConfirmation,
} from "@t3tools/contracts";
import { verifyDpopProof } from "@t3tools/shared/dpop";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { ServerSecretStore } from "../auth/ServerSecretStore.ts";
import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import { localMachineLabel } from "./deviceConfirmationRefusal.ts";
import {
  hostPublicKeyPattern,
  ownerShellKey,
  signOwnerConfirmation,
  verifyOwnerConfirmation,
} from "./linkedOrchestratorProof.ts";
import { linkedOrchestratorDevices } from "./peerLinkEnvironment.ts";
import { deviceIdentityTable } from "./personDeviceIdentity.ts";
import type { PersonDeviceRecord } from "./personDeviceStore.ts";

const devicePrefix = "device:";
const shellPrefix = "shell:";
const linkPrefix = "link:";
export const exactPairingIdentity = (sessionId: string) => `pairing:${sessionId}`;

export const confirmationIdentities = Effect.fn("BanneretOwnerConfirmation.identities")(
  function* () {
    const sql = (yield* Effect.serviceOption(SqlClient.SqlClient)).valueOrUndefined;
    if (!sql) return [];
    const now = DateTime.formatIso(yield* DateTime.now);
    yield* deviceIdentityTable(sql);
    const devices = yield* sql<{ session_id: string; thumbprint: string }>`
    SELECT s.session_id, COALESCE(s.proof_key_thumbprint, k.thumbprint) AS thumbprint
    FROM auth_sessions AS s LEFT JOIN banneret_person_device_keys AS k ON k.session_id = s.session_id
    WHERE s.subject IN ('one-time-token', 'cloud-connect') AND s.revoked_at IS NULL
      AND s.expires_at > ${now} AND s.client_device_type <> 'bot'
      AND (s.proof_key_thumbprint IS NOT NULL OR k.thumbprint IS NOT NULL)`;
    const links = yield* linkedOrchestratorDevices();
    return [
      ...devices.map((row) => ({
        sessionId: row.session_id,
        identity: devicePrefix + row.thumbprint,
        host: null,
      })),
      ...links.flatMap((link) =>
        link.environmentId && link.publicKey
          ? [
              {
                sessionId: link.sessionId,
                identity: linkPrefix + link.sessionId,
                host: {
                  environmentId: link.environmentId,
                  key: link.publicKey,
                  fullAccess: link.fullAccess,
                },
              },
            ]
          : [],
      ),
    ];
  },
);

type Identity = Effect.Success<ReturnType<typeof confirmationIdentities>>[number];

export const confirmedPeerIdentity = (
  rows: ReadonlyArray<Identity>,
  state: PersonDeviceRecord,
  environmentId: EnvironmentId,
  publicKey?: string,
  fullAccess = false,
) =>
  rows.find(
    (row) =>
      row.host?.environmentId === environmentId &&
      (publicKey === undefined || row.host.key === publicKey) &&
      (!fullAccess || row.host.fullAccess) &&
      state.confirmed.includes(row.sessionId) &&
      !state.denied?.includes(row.identity),
  )?.host?.key;

export const confirmationHost = Effect.map(localMachineLabel, (label) => label.slice(0, 256));

export const ownerDeviceKeys = Effect.fn("BanneretOwnerConfirmation.ownerDeviceKeys")(function* (
  state: PersonDeviceRecord,
) {
  const sql = (yield* Effect.serviceOption(SqlClient.SqlClient)).valueOrUndefined;
  if (!sql) return new Map<string, string>();
  yield* deviceIdentityTable(sql);
  const now = DateTime.formatIso(yield* DateTime.now);
  const rows = yield* sql<{
    session_id: string;
    subject: string;
    scopes: string;
    thumbprint: string;
  }>`
    SELECT s.session_id, s.subject, s.scopes, COALESCE(s.proof_key_thumbprint, k.thumbprint) AS thumbprint
    FROM auth_sessions AS s LEFT JOIN banneret_person_device_keys AS k ON k.session_id = s.session_id
    WHERE s.revoked_at IS NULL AND s.expires_at > ${now} AND s.client_device_type <> 'bot'
      AND (s.proof_key_thumbprint IS NOT NULL OR k.thumbprint IS NOT NULL)`;
  return new Map(
    rows.flatMap((row) =>
      row.scopes.includes(JSON.stringify(AuthAccessWriteScope)) &&
      !state.denied?.includes(devicePrefix + row.thumbprint) &&
      !state.denied?.includes(exactPairingIdentity(row.session_id)) &&
      (row.subject === "desktop-bootstrap" ||
        row.subject === "administrative-bootstrap" ||
        ((row.subject === "one-time-token" || row.subject === "cloud-connect") &&
          state.confirmed.includes(row.session_id)))
        ? [[row.session_id, row.thumbprint] as const]
        : [],
    ),
  );
});

const decode = Schema.decodeUnknownOption(Schema.fromJsonString(OwnerConfirmation));
export const confirmationOf = (record: SignedOwnerConfirmation) =>
  decode(record.payload).valueOrUndefined;
export const ownerDecisionHash = (record: SignedOwnerConfirmation) =>
  NodeCrypto.createHash("sha256")
    .update(JSON.stringify([record.signer, record.payload, record.signature]))
    .digest("base64url");

const verifyDevice = (record: SignedOwnerConfirmation, change: OwnerConfirmation) => {
  const canonical = record.signature
    .split(".")
    .every(
      (part) => part.length > 0 && Buffer.from(part, "base64url").toString("base64url") === part,
    );
  return verifyDpopProof({
    proof: canonical ? record.signature : undefined,
    method: "POST",
    url: ownerConfirmationUrl(record.payload),
    nowEpochSeconds: Math.floor(change.at / 1000),
  });
};

const untrustedOwnerDecision = () =>
  new PersonDeviceError({
    code: "not_person",
    message: "The decision was not signed by a verified owner device.",
  });
export const withdrawnPairing = () =>
  new PersonDeviceError({
    code: "withdrawn",
    message: "This confirmation was withdrawn. Pair a new device to confirm it.",
  });

export const verifyLocalDecision = Effect.fn("BanneretOwnerConfirmation.verifyLocal")(function* (
  state: PersonDeviceRecord,
  identity: string,
  confirmed: boolean,
  sessionId: string,
  record: SignedOwnerConfirmation,
) {
  const change = confirmationOf(record);
  const environment = (yield* Effect.serviceOption(ServerEnvironmentIdentity)).valueOrUndefined;
  if (
    !change ||
    record.signer !== "device" ||
    change.identity !== identity ||
    change.confirmed !== confirmed ||
    !environment ||
    change.origin !== (yield* environment.getEnvironmentId) ||
    Math.abs(change.at - (yield* Clock.currentTimeMillis)) > 60_000
  )
    return yield* untrustedOwnerDecision();
  const proof = verifyDevice(record, change);
  if (!proof.ok || proof.thumbprint !== (yield* ownerDeviceKeys(state)).get(sessionId))
    return yield* untrustedOwnerDecision();
  return record;
});

export const localShellIdentity = Effect.gen(function* () {
  const secrets = (yield* Effect.serviceOption(ServerSecretStore)).valueOrUndefined;
  if (!secrets) return undefined;
  return yield* ownerShellKey.pipe(
    Effect.provideService(ServerSecretStore, secrets),
    Effect.map((key) => shellPrefix + key),
  );
});

export const signShellWithdrawal = Effect.fn("BanneretOwnerConfirmation.shellWithdrawal")(
  function* (identity: string) {
    const environment = (yield* Effect.serviceOption(ServerEnvironmentIdentity)).valueOrUndefined;
    const secrets = (yield* Effect.serviceOption(ServerSecretStore)).valueOrUndefined;
    if (!environment || !secrets) return;
    // oxlint-disable-next-line effecttsgo/global-json-in-effect -- these exact bytes are what gets signed.
    const payload = JSON.stringify({
      origin: yield* environment.getEnvironmentId,
      host: yield* confirmationHost,
      identity,
      confirmed: false,
      at: yield* Clock.currentTimeMillis,
    } satisfies OwnerConfirmation);
    const signature = yield* signOwnerConfirmation(ownerConfirmationUrl(payload)).pipe(
      Effect.provideService(ServerSecretStore, secrets),
      Effect.mapError(untrustedOwnerDecision),
    );
    return { payload, signature, signer: "shell" as const };
  },
);

export const recordLocalDecision = (
  state: PersonDeviceRecord,
  identity: string,
  record: SignedOwnerConfirmation,
) => [
  ...(state.ownerDecisions ?? []).filter((entry) => confirmationOf(entry)?.identity !== identity),
  record,
];

export const ownerShellAuthorization = (
  state: PersonDeviceRecord,
  key: string,
  origin?: EnvironmentId,
) =>
  state.ownerDecisions?.find((record) => {
    const change = confirmationOf(record);
    return (
      record.signer === "device" &&
      change?.confirmed &&
      change.identity === shellPrefix + key &&
      (origin === undefined || change.origin === origin) &&
      !state.denied?.includes(change.identity)
    );
  });

export const applyOwnerConfirmations = Effect.fn("BanneretOwnerConfirmation.apply")(function* (
  state: PersonDeviceRecord,
  rows: ReadonlyArray<Identity>,
  incoming: ReadonlyArray<SignedOwnerConfirmation>,
  fromDeviceSession?: string,
) {
  const accepted: SignedOwnerConfirmation[] = [];
  if (incoming.length === 0) return { state, accepted };
  const keys = yield* ownerDeviceKeys(state);
  const ownerKeys = new Set(fromDeviceSession ? [keys.get(fromDeviceSession)] : keys.values());
  const confirmed = new Set(state.confirmed);
  const denied = new Set(state.denied);
  const applied = { ...state.verifiedApplied };
  const decisions = new Map<string, SignedOwnerConfirmation>();
  const shellKeys = new Map<string, EnvironmentId>();
  for (const record of state.ownerDecisions ?? []) {
    const change = confirmationOf(record);
    if (!change) continue;
    decisions.set(change.identity, record);
    if (
      change.confirmed &&
      record.signer === "device" &&
      change.identity.startsWith(shellPrefix) &&
      !denied.has(change.identity)
    )
      shellKeys.set(change.identity.slice(shellPrefix.length), change.origin);
  }
  const rowByIdentity = Map.groupBy(rows, (row) => row.identity);
  let first = state.first;
  let changed = false;
  const seen = new Set<string>();
  for (const record of incoming) {
    const change = confirmationOf(record);
    if (!change || denied.has(change.identity)) continue;
    const shell = change.identity.startsWith(shellPrefix);
    const device = change.identity.startsWith(devicePrefix);
    const link = change.identity.startsWith(linkPrefix);
    const pairing = change.identity.startsWith("pairing:");
    if (
      !(device || link || shell || pairing) ||
      (pairing && change.confirmed) ||
      (shell && !hostPublicKeyPattern.test(change.identity.slice(shellPrefix.length)))
    )
      continue;
    if (record.signer === "device") {
      const proof = verifyDevice(record, change);
      if (
        !proof.ok ||
        !ownerKeys.has(proof.thumbprint) ||
        (change.confirmed && change.identity === devicePrefix + proof.thumbprint)
      )
        continue;
    } else {
      if (
        change.confirmed ||
        fromDeviceSession ||
        ![...shellKeys].some(
          ([key, origin]) =>
            origin === change.origin &&
            verifyOwnerConfirmation(ownerConfirmationUrl(record.payload), record.signature, key),
        )
      )
        continue;
    }
    const hash = ownerDecisionHash(record);
    if (seen.has(hash)) continue;
    seen.add(hash);
    if (decisions.has(change.identity) && change.confirmed) continue;
    const matches = rowByIdentity.get(change.identity) ?? [];
    accepted.push(record);
    if (!change.confirmed) {
      denied.add(change.identity);
      if (device) ownerKeys.delete(change.identity.slice(devicePrefix.length));
      if (shell) shellKeys.delete(change.identity.slice(shellPrefix.length));
      if (link || pairing) {
        const sessionId = change.identity.slice(change.identity.indexOf(":") + 1);
        ownerKeys.delete(keys.get(sessionId));
        confirmed.delete(sessionId);
        delete applied[sessionId];
      }
      for (const row of matches) {
        confirmed.delete(row.sessionId);
        delete applied[row.sessionId];
      }
    } else if (shell) {
      shellKeys.set(change.identity.slice(shellPrefix.length), change.origin);
    } else {
      for (const row of matches) {
        if (confirmed.has(row.sessionId) || denied.has(exactPairingIdentity(row.sessionId)))
          continue;
        confirmed.add(row.sessionId);
        applied[row.sessionId] = change.host;
        if (first?.kind === "pending" && first.sessionId === row.sessionId) first = null;
      }
      if (!fromDeviceSession && device && matches.length > 0) {
        const updated = yield* ownerDeviceKeys({
          ...state,
          confirmed: [...confirmed],
          denied: [...denied],
        });
        for (const key of updated.values()) ownerKeys.add(key);
      }
    }
    if (!change.confirmed || shell || matches.length > 0) {
      decisions.set(change.identity, record);
      changed = true;
    }
  }
  return {
    accepted,
    state: changed
      ? {
          ...state,
          ownerDecisions: [...decisions.values()],
          confirmed: [...confirmed],
          denied: [...denied],
          verifiedApplied: applied,
          first,
          revision: NodeCrypto.randomUUID(),
        }
      : state,
  };
});

/**
 * A confirmed session that turns out to be a withdrawn device loses its confirmation: the withdrawal
 * arrived while nothing here said which device the session was.
 */
export const withoutWithdrawnDevice = (
  state: PersonDeviceRecord,
  sessionId: string,
  thumbprint: string,
): PersonDeviceRecord => {
  if (!state.confirmed.includes(sessionId) || !state.denied?.includes(devicePrefix + thumbprint))
    return state;
  const applied = { ...state.verifiedApplied };
  delete applied[sessionId];
  return {
    ...state,
    confirmed: state.confirmed.filter((id) => id !== sessionId),
    verifiedApplied: applied,
    revision: NodeCrypto.randomUUID(),
  };
};

export const retainedOwnerDecisions = (
  state: PersonDeviceRecord,
  rows: ReadonlyArray<Identity>,
) => {
  const identities = new Set(rows.map((row) => row.identity));
  return (state.ownerDecisions ?? []).filter((record) => {
    const change = confirmationOf(record);
    return (
      change &&
      (!change.confirmed ||
        change.identity.startsWith(shellPrefix) ||
        identities.has(change.identity))
    );
  });
};
