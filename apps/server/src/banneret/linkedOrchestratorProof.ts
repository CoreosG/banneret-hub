// @effect-diagnostics nodeBuiltinImport:off - Node signs the narrowly scoped peer attestation with Ed25519.
import * as NodeCrypto from "node:crypto";
import {
  EnvironmentId,
  LinkedMoveRolePlan,
  OrchestratorMcpFailure,
  ProjectId,
  RuntimeMode,
  ThreadId,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { ServerSecretStore } from "../auth/ServerSecretStore.ts";
import type { ServerEnvironment } from "../environment/ServerEnvironment.ts";

const keyName = "banneret-linked-orchestrator-signing-key";
const proofLifetime = 30_000;
const clockSkew = 5_000;

// RFC 8410 wraps an Ed25519 seed in this fixed PKCS#8 prefix.
const privateKey = (seed: Uint8Array) =>
  NodeCrypto.createPrivateKey({
    key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]),
    format: "der",
    type: "pkcs8",
  });

const signingSeed = (secrets: ServerSecretStore["Service"]) =>
  secrets.getOrCreateRandom(keyName, 32);

const hostPublicKey = (seed: Uint8Array) =>
  NodeCrypto.createPublicKey(privateKey(seed))
    .export({ format: "der", type: "spki" })
    .toString("base64url");

export const ownerShellKey = Effect.map(
  Effect.flatMap(ServerSecretStore, signingSeed),
  hostPublicKey,
);

// `audience` is the environment being paired with. `resource` alone does not name it: a receiver reads
// its own address from the request, so a host that was handed this proof could replay it with that address.
const pairingPayload = (
  audience: string,
  environmentId: string,
  key: string,
  resource: string,
  challenge: string,
) =>
  JSON.stringify(["banneret-peer-pairing-v2", audience, environmentId, key, resource, challenge]);

export const pairingRedirect = <E, R>(
  redirectUri: string,
  environment: Pick<ServerEnvironment["Service"], "getDescriptor">,
  secrets: ServerSecretStore["Service"],
  failStorage: (error: Effect.Error<ReturnType<typeof signingSeed>>) => Effect.Effect<never, E, R>,
) =>
  Effect.fn("Banneret.pairingRedirect")(function* (origin: string, audience: EnvironmentId) {
    const seed = yield* signingSeed(secrets).pipe(Effect.catch(failStorage));
    const url = new URL(redirectUri);
    const { environmentId } = yield* environment.getDescriptor;
    const key = hostPublicKey(seed);
    const nonce = NodeCrypto.randomBytes(16);
    const signature = NodeCrypto.sign(
      null,
      Buffer.from(
        pairingPayload(audience, environmentId, key, `${origin}/mcp`, nonce.toString("base64url")),
      ),
      privateKey(seed),
    );
    // PKCE commits the recipient's single-use OAuth code to this private proof.
    const verifier = Buffer.concat([nonce, signature]).toString("base64url");
    url.searchParams.set("environment", environmentId);
    url.searchParams.set("orchestratorKey", key);
    return { redirectUri: url.href, verifier };
  });

export const hostPublicKeyPattern = /^[A-Za-z0-9_-]{59}$/;
export const linkOrchestratorKeyOf = (redirectUri: string) => {
  const key = URL.parse(redirectUri)?.searchParams.get("orchestratorKey");
  return key && hostPublicKeyPattern.test(key) ? key : undefined;
};
export const verifiedPairingKey = (
  redirectUri: string,
  environmentId: string,
  resource: string | undefined,
  challenge: string | undefined,
  verifier: string | undefined,
  audience: EnvironmentId | undefined,
) => {
  const key = URL.parse(redirectUri)?.searchParams.get("orchestratorKey");
  if (
    !audience ||
    !resource ||
    !challenge ||
    !key ||
    !hostPublicKeyPattern.test(key) ||
    !verifier ||
    !/^[A-Za-z0-9_-]{107}$/.test(verifier) ||
    NodeCrypto.createHash("sha256").update(verifier).digest("base64url") !== challenge
  )
    return;
  const proof = Buffer.from(verifier, "base64url");
  if (proof.toString("base64url") !== verifier) return;
  return verifyHostPayload(
    pairingPayload(
      audience,
      environmentId,
      key,
      resource,
      proof.subarray(0, 16).toString("base64url"),
    ),
    proof.subarray(16).toString("base64url"),
    key,
  )
    ? key
    : undefined;
};

const move = Schema.Struct({
  action: Schema.Literals(["plan", "copy"]),
  threadId: ThreadId,
  projectId: Schema.NullOr(ProjectId),
});
const confirmedMove = Schema.Struct({
  ...move.fields,
  action: Schema.Literal("move"),
  rolePlan: LinkedMoveRolePlan,
});
const designate = Schema.Struct({
  action: Schema.Literals(["set", "clear"]),
  threadId: ThreadId,
  projectId: ProjectId,
  workspace: Schema.optionalKey(Schema.NonEmptyString),
  replace: Schema.optionalKey(Schema.Literal("keep")),
});
export const LinkedOrganization = Schema.Union([move, confirmedMove, designate]);
export type LinkedOrganization = typeof LinkedOrganization.Type;

const ProofClaims = Schema.Struct({
  from: EnvironmentId,
  to: EnvironmentId,
  threadId: ThreadId,
  title: Schema.String,
  company: Schema.NullOr(Schema.Struct({ origin: Schema.String, memberId: Schema.String })),
  operation: LinkedOrganization,
  personApproved: Schema.optionalKey(Schema.Literal(true)),
  limits: Schema.Struct({
    runtimeMode: RuntimeMode,
    interactionMode: Schema.Literal("default"),
  }),
  expiresAt: Schema.Int,
  nonce: Schema.String.check(Schema.isPattern(/^[a-f0-9-]{36}$/)),
});
const ClaimsJson = Schema.fromJsonString(ProofClaims);
const decodeClaims = Schema.decodeUnknownOption(ClaimsJson);
const encodeClaims = Schema.encodeEffect(ClaimsJson);
type ProofClaims = typeof ProofClaims.Type;

export const LinkedOrganizationAttestation = Schema.Struct({
  claims: Schema.String.check(Schema.isMaxLength(8192)),
  signature: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{86}$/)),
});

export const signLinkedOrganization = Effect.fn("BanneretLinkedOrganization.sign")(function* (
  claims: Omit<ProofClaims, "nonce" | "expiresAt">,
  beforeSign: Effect.Effect<void, OrchestratorMcpFailure> = Effect.void,
) {
  const secrets = yield* Effect.serviceOption(ServerSecretStore).pipe(
    Effect.flatMap(Effect.fromOption),
  );
  const seed = yield* signingSeed(secrets);
  const now = yield* Clock.currentTimeMillis;
  const text = yield* encodeClaims({
    ...claims,
    expiresAt: now + proofLifetime,
    nonce: yield* (yield* SecureRandom.SecureRandom).uuidV4(),
  });
  yield* beforeSign;
  const signature = NodeCrypto.sign(null, Buffer.from(text), privateKey(seed)).toString(
    "base64url",
  );
  return { claims: text, signature };
});

export const verifyLinkedOrganization = (
  proof: typeof LinkedOrganizationAttestation.Type,
  key: string,
  incoming: { readonly from: EnvironmentId; readonly to: EnvironmentId },
  now: number,
) => {
  const decoded = decodeClaims(proof.claims);
  if (decoded._tag === "None") return undefined;
  const claims = decoded.value;
  if (
    claims.from !== incoming.from ||
    claims.to !== incoming.to ||
    claims.expiresAt <= now ||
    claims.expiresAt > now + proofLifetime + clockSkew
  )
    return undefined;
  return verifyHostPayload(proof.claims, proof.signature, key) ? claims : undefined;
};

const verifyHostPayload = (payload: string, signature: string, key: string) => {
  try {
    const publicKey = NodeCrypto.createPublicKey({
      key: Buffer.from(key, "base64url"),
      format: "der",
      type: "spki",
    });
    if (
      publicKey.asymmetricKeyType === "ed25519" &&
      NodeCrypto.verify(null, Buffer.from(payload), publicKey, Buffer.from(signature, "base64url"))
    )
      return true;
  } catch {
    return false;
  }
  return false;
};

const ownerConfirmationPayload = (payload: string) => `banneret-owner-confirmation-v1\n${payload}`;

export const signOwnerConfirmation = Effect.fn("BanneretOwnerConfirmation.sign")(function* (
  payload: string,
) {
  const seed = yield* signingSeed(yield* ServerSecretStore);
  return NodeCrypto.sign(
    null,
    Buffer.from(ownerConfirmationPayload(payload)),
    privateKey(seed),
  ).toString("base64url");
});

export const verifyOwnerConfirmation = (payload: string, signature: string, key: string) =>
  verifyHostPayload(ownerConfirmationPayload(payload), signature, key);

const handoffRolePayload = (payload: string) => `banneret-handoff-role-v1\n${payload}`;

export const signHandoffRole = Effect.fn("BanneretHandoffRole.sign")(function* (payload: string) {
  const seed = yield* signingSeed(yield* ServerSecretStore);
  return NodeCrypto.sign(null, Buffer.from(handoffRolePayload(payload)), privateKey(seed)).toString(
    "base64url",
  );
});

export const verifyHandoffRole = (payload: string, signature: string, key: string) =>
  verifyHostPayload(handoffRolePayload(payload), signature, key);

const agentSenderPayload = (payload: string) => `banneret-linked-agent-sender-v1\n${payload}`;

export const signLinkedAgentSender = Effect.fn("BanneretLinkedAgentSender.sign")(function* (
  payload: string,
) {
  const seed = yield* signingSeed(yield* ServerSecretStore);
  return NodeCrypto.sign(null, Buffer.from(agentSenderPayload(payload)), privateKey(seed)).toString(
    "base64url",
  );
});

export const verifyLinkedAgentSender = (payload: string, signature: string, key: string) =>
  verifyHostPayload(agentSenderPayload(payload), signature, key);

/** A proof goes from unused to consumed before dispatch, including across simultaneous requests and restarts. */
export const consumeLinkedOrganization = Effect.fn("BanneretLinkedOrganization.consume")(function* (
  claims: Pick<ProofClaims, "nonce" | "expiresAt">,
  now: number,
) {
  const sql = Option.getOrUndefined(yield* Effect.serviceOption(SqlClient.SqlClient));
  if (!sql) return false;
  yield* sql`CREATE TABLE IF NOT EXISTS banneret_linked_organization_proofs (
    nonce TEXT PRIMARY KEY NOT NULL, expires_at INTEGER NOT NULL
  )`;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* sql`DELETE FROM banneret_linked_organization_proofs WHERE expires_at <= ${now}`;
      const rows = yield* sql`INSERT INTO banneret_linked_organization_proofs (nonce, expires_at)
      VALUES (${claims.nonce}, ${claims.expiresAt}) ON CONFLICT DO NOTHING RETURNING nonce`;
      return rows.length === 1;
    }),
  );
});
