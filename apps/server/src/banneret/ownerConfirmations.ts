import { managedCapabilityDenial } from "@t3tools/contracts";
import { anyWorkspacePolicy } from "./workspacePolicy.ts";
// oxlint-disable effecttsgo/node-builtin-import -- A fresh challenge binds each signed reply to this request.
import * as NodeCrypto from "node:crypto";
import {
  EnvironmentId,
  SignedOwnerConfirmation,
  ThreadId,
  linkOriginIsFenced,
} from "@t3tools/contracts";
import * as ByteSize from "effect/ByteSize";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpIncomingMessage,
  HttpRouter,
  HttpServerResponse,
} from "effect/http";
import { ServerSecretStore } from "../auth/ServerSecretStore.ts";
import { EnvironmentAuth, parseBearerToken } from "../auth/EnvironmentAuth.ts";
import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { publicThread } from "./chat/recipeSetupPrivacy.ts";
import { unassignedScratchIds } from "./ScratchOwnership.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { localMachineLabel } from "./deviceConfirmationRefusal.ts";
import {
  hostPublicKeyPattern,
  ownerShellKey,
  signOwnerConfirmation,
  verifyOwnerConfirmation,
} from "./linkedOrchestratorProof.ts";
import {
  applyOwnerConfirmations,
  confirmationIdentities,
  confirmedPeerIdentity,
  confirmationOf,
  ownerShellAuthorization,
  retainedOwnerDecisions,
} from "./ownerConfirmationState.ts";
import {
  hasVerifiedIncomingPeer,
  linkedOrchestratorDevices,
  recordVerifiedPeerKey,
} from "./peerLinkEnvironment.ts";
import { OwnerGossip } from "./ownerDecisionGossip.ts";
import { readPersonDevices, updatePersonDevices } from "./personDeviceStore.ts";

import { ownerConfirmationsPath } from "./httpDispatchCatalog.ts";
const envelope = Schema.Struct({
  payload: Schema.String,
  signature: Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9_-]{86}$/)),
});
const challenge = Schema.Struct({
  from: EnvironmentId,
  to: EnvironmentId,
  nonce: Schema.String.check(Schema.isPattern(/^[0-9a-f-]{36}$/)),
  expiresAt: Schema.Int,
  threads: Schema.optionalKey(Schema.Array(ThreadId).check(Schema.isMaxLength(40))),
});
const cursor = Schema.Struct({ epoch: Schema.String, offset: Schema.Int });
type Cursor = typeof cursor.Type;
const decisions = Schema.Array(SignedOwnerConfirmation).check(Schema.isMaxLength(64));
const response = Schema.Struct({
  ...challenge.fields,
  host: Schema.String.check(Schema.isMaxLength(256)),
  key: Schema.String.check(Schema.isPattern(hostPublicKeyPattern)),
  epoch: Schema.String,
  linkExpiresAt: Schema.optionalKey(Schema.Int),
  authorization: Schema.optionalKey(SignedOwnerConfirmation),
  decisions,
  cursor: Schema.optionalKey(cursor),
  titles: Schema.Array(Schema.Struct({ id: ThreadId, title: Schema.String })),
});
const encodePayload = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const decodeEnvelope = Schema.decodeUnknownOption(envelope);
const decodeChallenge = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      ...challenge.fields,
      senderKey: Schema.String.check(Schema.isPattern(hostPublicKeyPattern)),
      sessionProof: Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9_-]{43}$/)),
      exchange: Schema.optionalKey(Schema.Struct({ after: Schema.optionalKey(cursor), decisions })),
    }),
  ),
);
const decodeResponse = Schema.decodeUnknownOption(Schema.fromJsonString(response));

const sessionProof = (token: string) =>
  NodeCrypto.createHash("sha256").update(token).digest("base64url");
const denied = HttpServerResponse.empty({ status: 403 });
const ownerLinkEnabled = Effect.gen(function* () {
  if (!(yield* anyWorkspacePolicy("deviceConfirmation"))) return false;
  const settings = yield* ServerSettingsService;
  const ceiling = settings.managedPolicy?.limits?.maxRuntimeMode;
  return (
    (ceiling === undefined || ceiling === "full-access") &&
    managedCapabilityDenial(settings.managedPolicy, "linkedEnvironments") === undefined
  );
});

const hasOutgoingLink = Effect.fn("BanneretOwnerConfirmation.outgoing")(function* (
  links: PeerLinks.PeerLinks["Service"],
  environmentId: EnvironmentId,
  fullAccess = false,
) {
  const link = (yield* links.get(environmentId)).valueOrUndefined;
  return (
    link &&
    (!fullAccess || link.access === "full-access") &&
    DateTime.isGreaterThan(link.expiresAt, yield* DateTime.now)
  );
});

const envelopeFor = Effect.fn("BanneretOwnerConfirmation.envelope")(function* (body: object) {
  const payload = yield* encodePayload(body);
  return { payload, signature: yield* signOwnerConfirmation(payload) };
});

const titlesOnThisHost = Effect.fn("BanneretOwnerConfirmation.threadTitles")(function* (
  ids: ReadonlyArray<ThreadId>,
) {
  const threads = (yield* Effect.serviceOption(ThreadManagementService)).valueOrUndefined;
  if (!threads || ids.length === 0) return [];
  const unassigned = yield* unassignedScratchIds;
  const shells = yield* Effect.forEach(
    ids,
    (id) => threads.getThreadShell(id).pipe(Effect.orElseSucceed(() => null)),
    { concurrency: 4 },
  );
  return shells.flatMap((shell) =>
    shell &&
    publicThread(shell) &&
    !unassigned.has(shell.id) &&
    (!shell.linkOrigin || !linkOriginIsFenced(shell.linkOrigin))
      ? [{ id: shell.id, title: shell.title }]
      : [],
  );
});

const ingest = Effect.fn("BanneretOwnerConfirmation.ingest")(function* (
  gossip: OwnerGossip["Service"],
  records: ReadonlyArray<SignedOwnerConfirmation>,
) {
  const { durable, accepted } = yield* updatePersonDevices((state) =>
    Effect.gen(function* () {
      const rows = yield* confirmationIdentities();
      const result = yield* applyOwnerConfirmations(state, rows, records);
      const durable = retainedOwnerDecisions(result.state, rows);
      const pruned = durable.length !== (result.state.ownerDecisions?.length ?? 0);
      const next = pruned ? { ...result.state, ownerDecisions: durable } : result.state;
      return { ...(next !== state && { next }), value: { durable, accepted: result.accepted } };
    }),
  );
  gossip.refresh(durable, accepted);
});

export const ownerConfirmationsRoute = Layer.unwrap(
  Effect.gen(function* () {
    const links = (yield* Effect.serviceOption(PeerLinks.PeerLinks)).valueOrUndefined;
    const gossip = yield* OwnerGossip;
    return HttpRouter.add("POST", ownerConfirmationsPath, (request) =>
      Effect.gen(function* () {
        if (request.headers.origin !== undefined || !(yield* ownerLinkEnabled)) return denied;
        const caller = yield* (yield* EnvironmentAuth).authenticateMcpClient(request);
        if (!caller.peerLink) return denied;
        const signed = decodeEnvelope(
          yield* request.json.pipe(
            Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.mebibytes(1)),
          ),
        ).valueOrUndefined;
        const query = signed && decodeChallenge(signed.payload).valueOrUndefined;
        const here = yield* (yield* ServerEnvironmentIdentity).getEnvironmentId;
        const now = yield* Clock.currentTimeMillis;
        if (
          !query ||
          !signed ||
          query.from === here ||
          query.to !== here ||
          query.expiresAt <= now ||
          query.expiresAt > now + 60_000
        )
          return denied;
        if (
          query.threads &&
          (query.exchange ||
            caller.access !== "full-access" ||
            !links ||
            !(yield* hasOutgoingLink(links, query.from, true)))
        )
          return denied;
        const state = yield* readPersonDevices;
        const [peer] = yield* linkedOrchestratorDevices(caller.sessionId);
        const token = parseBearerToken(request);
        const identity = `link:${caller.sessionId}`;
        if (
          !state ||
          peer?.environmentId !== query.from ||
          !state.confirmed.includes(caller.sessionId) ||
          state.denied?.includes(identity) ||
          !token ||
          query.sessionProof !== sessionProof(token) ||
          (peer.publicKey && peer.publicKey !== query.senderKey) ||
          !verifyOwnerConfirmation(signed.payload, signed.signature, query.senderKey)
        )
          return denied;
        const secrets = (yield* Effect.serviceOption(ServerSecretStore)).valueOrUndefined;
        if (!secrets) return denied;
        // An existing exact pairing can prove its key with a challenge bound to its live credential.
        if (
          !peer.publicKey &&
          (query.threads ||
            query.exchange ||
            !(yield* recordVerifiedPeerKey(caller.sessionId, query.senderKey, query.sessionProof)))
        )
          return denied;
        if (query.exchange) yield* ingest(gossip, query.exchange.decisions);
        const latest = yield* readPersonDevices;
        if (!latest?.confirmed.includes(caller.sessionId) || latest.denied?.includes(identity))
          return denied;
        const key = yield* ownerShellKey.pipe(Effect.provideService(ServerSecretStore, secrets));
        const { from, to, nonce, expiresAt, threads } = query;
        return HttpServerResponse.jsonUnsafe(
          yield* envelopeFor({
            from,
            to,
            nonce,
            expiresAt,
            threads,
            key,
            epoch: gossip.epoch,
            host: (yield* localMachineLabel).slice(0, 256),
            ...(caller.linkExpiresAt && {
              linkExpiresAt: DateTime.toEpochMillis(caller.linkExpiresAt),
            }),
            authorization: !query.threads ? ownerShellAuthorization(latest, key) : undefined,
            ...(query.exchange ? gossip.page(query.exchange.after) : { decisions: [] }),
            titles: yield* titlesOnThisHost(query.threads ?? []),
          }).pipe(Effect.provideService(ServerSecretStore, secrets)),
          {
            headers: { "cache-control": "no-store" },
          },
        );
      }).pipe(Effect.orElseSucceed(() => denied)),
    );
  }),
);

const requestSnapshot = Effect.fn("BanneretOwnerConfirmation.requestSnapshot")(function* (
  links: PeerLinks.PeerLinks["Service"],
  from: EnvironmentId,
  to: EnvironmentId,
  key: string | undefined,
  options: {
    threads?: ReadonlyArray<ThreadId>;
    exchange?: { after?: Cursor; decisions: ReadonlyArray<SignedOwnerConfirmation> };
  },
) {
  if (!(yield* hasOutgoingLink(links, to, options.threads !== undefined))) return;
  const destination = yield* links.resolve(to);
  if (options.threads && destination.link.access !== "full-access") return;
  const query = {
    from,
    to,
    nonce: NodeCrypto.randomUUID(),
    expiresAt: (yield* Clock.currentTimeMillis) + 30_000,
    senderKey: yield* ownerShellKey,
    sessionProof: sessionProof(destination.token),
    ...options,
  };
  const http = yield* HttpClient.HttpClient;
  const reply = yield* http
    .execute(
      HttpClientRequest.post(new URL(ownerConfirmationsPath, destination.url)).pipe(
        HttpClientRequest.bearerToken(destination.token),
        HttpClientRequest.bodyJsonUnsafe(yield* envelopeFor(query)),
      ),
    )
    .pipe(Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }));
  if (reply.status !== 200) return;
  const signed = decodeEnvelope(
    yield* reply.json.pipe(
      Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.mebibytes(1)),
    ),
  ).valueOrUndefined;
  const claims = signed && decodeResponse(signed.payload).valueOrUndefined;
  if (
    !claims ||
    !signed ||
    (key !== undefined && claims.key !== key) ||
    !verifyOwnerConfirmation(signed.payload, signed.signature, claims.key) ||
    claims.from !== from ||
    claims.to !== to ||
    claims.nonce !== query.nonce ||
    claims.expiresAt !== query.expiresAt ||
    claims.expiresAt <= (yield* Clock.currentTimeMillis)
  )
    return;
  if (key && claims.linkExpiresAt !== undefined)
    yield* links.recordExpiry(to, DateTime.makeUnsafe(claims.linkExpiresAt));
  return claims;
});

const exchangeWith = Effect.fn("BanneretOwnerConfirmation.exchange")(function* (
  gossip: OwnerGossip["Service"],
  links: PeerLinks.PeerLinks["Service"],
  from: EnvironmentId,
  to: EnvironmentId,
) {
  const initial = yield* readPersonDevices;
  if (!initial) return;
  const initialRows = yield* confirmationIdentities();
  const key = confirmedPeerIdentity(initialRows, initial, to);
  const hello = yield* requestSnapshot(links, from, to, key, {});
  if (!hello) return;
  const state = yield* readPersonDevices;
  if (!state) return;
  const rows = yield* confirmationIdentities();
  const confirmed = confirmedPeerIdentity(rows, state, to, hello.key);
  if (!confirmed) {
    // An ended or explicitly unconfirmed incoming pairing cannot fall back to an outbound route.
    if (yield* hasVerifiedIncomingPeer(to, hello.key)) return;
    if (hello.authorization) {
      const enrollment = confirmationOf(hello.authorization);
      if (enrollment?.identity === `shell:${hello.key}` && enrollment.origin === to)
        yield* ingest(gossip, [hello.authorization]);
    }
    const enrolled = yield* readPersonDevices;
    if (!enrolled || !ownerShellAuthorization(enrolled, hello.key, to)) return;
  }
  const remembered = gossip.peers.get(to);
  const previous =
    remembered?.key === hello.key && remembered.epoch === hello.epoch ? remembered : undefined;
  const page = gossip.page(previous?.sent);
  const reply = yield* requestSnapshot(links, from, to, hello.key, {
    exchange: {
      ...(previous?.received && { after: previous.received }),
      decisions: page.decisions,
    },
  });
  if (!reply?.cursor || reply.epoch !== hello.epoch) return;
  yield* ingest(gossip, reply.decisions);
  gossip.peers.set(to, {
    key: hello.key,
    epoch: hello.epoch,
    received: reply.cursor,
    sent: page.cursor,
  });
});

export const syncOwnerConfirmations = Effect.fn("BanneretOwnerConfirmation.sync")(function* () {
  if (!(yield* ownerLinkEnabled)) return;
  const links = yield* PeerLinks.PeerLinks;
  const peers = yield* links.names;
  if (peers.length === 0) return;
  const gossip = yield* OwnerGossip;
  const here = yield* (yield* ServerEnvironmentIdentity).getEnvironmentId;
  yield* ingest(gossip, []);
  const live = new Set(peers.map(({ environmentId }) => environmentId));
  for (const id of gossip.peers.keys()) if (!live.has(id)) gossip.peers.delete(id);
  yield* Effect.forEach(
    peers.filter(({ environmentId }) => environmentId !== here),
    ({ environmentId }) =>
      exchangeWith(gossip, links, here, environmentId).pipe(
        Effect.timeoutOption("15 seconds"),
        Effect.ignore,
      ),
    { concurrency: 3, discard: true },
  );
});

export const readOwnerThreadTitles = Effect.fn("BanneretOwnerConfirmation.readRemoteTitles")(
  function* (to: EnvironmentId, publicKey: string, threadIds: ReadonlyArray<ThreadId>) {
    if (!(yield* anyWorkspacePolicy("deviceConfirmation"))) return undefined;
    const links = (yield* Effect.serviceOption(PeerLinks.PeerLinks)).valueOrUndefined;
    const identity = (yield* Effect.serviceOption(ServerEnvironmentIdentity)).valueOrUndefined;
    const http = (yield* Effect.serviceOption(HttpClient.HttpClient)).valueOrUndefined;
    const secrets = (yield* Effect.serviceOption(ServerSecretStore)).valueOrUndefined;
    const settings = (yield* Effect.serviceOption(ServerSettingsService)).valueOrUndefined;
    const state = yield* readPersonDevices;
    if (
      !links ||
      !identity ||
      !http ||
      !secrets ||
      !settings ||
      !state ||
      !(yield* ownerLinkEnabled.pipe(Effect.provideService(ServerSettingsService, settings)))
    )
      return undefined;
    const key = confirmedPeerIdentity(yield* confirmationIdentities(), state, to, publicKey, true);
    if (!key) return undefined;
    return yield* requestSnapshot(links, yield* identity.getEnvironmentId, to, key, {
      threads: threadIds,
    }).pipe(
      Effect.provideService(HttpClient.HttpClient, http),
      Effect.provideService(ServerSecretStore, secrets),
      Effect.timeoutOption("3 seconds"),
      Effect.map((reply) => reply.valueOrUndefined),
    );
  },
);

export const ownerConfirmationLayer = Layer.effectDiscard(
  syncOwnerConfirmations().pipe(
    Effect.ignore({ log: true }),
    Effect.repeat(Schedule.spaced("30 seconds")),
    Effect.forkScoped({ startImmediately: true }),
  ),
);
