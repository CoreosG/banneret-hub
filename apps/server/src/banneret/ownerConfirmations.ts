import { resolveWorkspacePolicy } from "./workspacePolicy.ts";
// @effect-diagnostics nodeBuiltinImport:off - A fresh challenge binds each signed reply to this request.
import * as NodeCrypto from "node:crypto";
import { EnvironmentId, ThreadId, linkOriginIsFenced } from "@t3tools/contracts";
import * as ByteSize from "effect/ByteSize";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as SqlClient from "effect/sql/SqlClient";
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
import { EnvironmentAuth } from "../auth/EnvironmentAuth.ts";
import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { publicThread } from "./chat/recipeSetupPrivacy.ts";
import { unassignedScratchIds } from "./ScratchOwnership.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { localMachineLabel } from "./deviceConfirmationRefusal.ts";
import { signOwnerConfirmation, verifyOwnerConfirmation } from "./linkedOrchestratorProof.ts";
import {
  applyOwnerConfirmations,
  confirmationIdentities,
  confirmedPeerIdentity,
  ownerConfirmationClaims,
} from "./ownerConfirmationState.ts";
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
const response = Schema.Struct({
  ...challenge.fields,
  host: Schema.String.check(Schema.isMaxLength(256)),
  linkExpiresAt: Schema.optionalKey(Schema.Int),
  identities: Schema.Array(
    Schema.Struct({
      identity: Schema.String.check(Schema.isMaxLength(500)),
      host: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
    }),
  ),
  titles: Schema.Array(Schema.Struct({ id: ThreadId, title: Schema.String })),
});
const encodePayload = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const decodeEnvelope = Schema.decodeUnknownOption(envelope);
const decodeChallenge = Schema.decodeUnknownOption(Schema.fromJsonString(challenge));
const decodeResponse = Schema.decodeUnknownOption(Schema.fromJsonString(response));
const denied = HttpServerResponse.empty({ status: 403 });
const ownerLinkEnabled = Effect.gen(function* () {
  if (!(yield* resolveWorkspacePolicy("deviceConfirmation"))) return false;
  const settings = yield* ServerSettingsService;
  const ceiling = settings.managedPolicy?.limits?.maxRuntimeMode;
  return (
    (ceiling === undefined || ceiling === "full-access") &&
    (yield* settings.getSettings).linkedEnvironmentsEnabled
  );
});

const hasOutgoingFullLink = Effect.fn("BanneretOwnerConfirmation.outgoingFull")(function* (
  links: PeerLinks.PeerLinks["Service"],
  environmentId: EnvironmentId,
) {
  const link = (yield* links.get(environmentId)).valueOrUndefined;
  return (
    link?.access === "full-access" && DateTime.isGreaterThan(link.expiresAt, yield* DateTime.now)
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

export const ownerConfirmationsRoute = Layer.unwrap(
  Effect.gen(function* () {
    const links = (yield* Effect.serviceOption(PeerLinks.PeerLinks)).valueOrUndefined;
    return HttpRouter.add("POST", ownerConfirmationsPath, (request) =>
      Effect.gen(function* () {
        if (request.headers.origin !== undefined || !(yield* ownerLinkEnabled)) return denied;
        const caller = yield* (yield* EnvironmentAuth).authenticateMcpClient(request);
        if (!caller.peerLink || caller.access !== "full-access") return denied;
        const signed = decodeEnvelope(
          yield* request.json.pipe(
            Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.kibibytes(16)),
          ),
        ).valueOrUndefined;
        if (!signed) return denied;
        const query = decodeChallenge(signed.payload).valueOrUndefined;
        const here = yield* (yield* ServerEnvironmentIdentity).getEnvironmentId;
        const now = yield* Clock.currentTimeMillis;
        if (
          !query ||
          query.from === here ||
          query.to !== here ||
          query.expiresAt <= now ||
          query.expiresAt > now + 60_000
        )
          return denied;
        if (!links || !(yield* hasOutgoingFullLink(links, query.from))) return denied;
        const database = (yield* Effect.serviceOption(SqlClient.SqlClient)).valueOrUndefined;
        const secrets = (yield* Effect.serviceOption(ServerSecretStore)).valueOrUndefined;
        if (!database || !secrets) return denied;
        const host = (yield* localMachineLabel).slice(0, 256);
        const identities = yield* updatePersonDevices((state) =>
          Effect.gen(function* () {
            const rows = yield* confirmationIdentities().pipe(
              Effect.provideService(SqlClient.SqlClient, database),
            );
            const key = confirmedPeerIdentity(rows, state, query.from, caller.sessionId);
            return {
              value:
                key && verifyOwnerConfirmation(signed.payload, signed.signature, key)
                  ? ownerConfirmationClaims(rows, state, host)
                  : undefined,
            };
          }),
        );
        if (!identities) return denied;
        return HttpServerResponse.jsonUnsafe(
          yield* envelopeFor({
            ...query,
            host,
            ...(caller.linkExpiresAt && {
              linkExpiresAt: DateTime.toEpochMillis(caller.linkExpiresAt),
            }),
            identities: query.threads ? [] : identities,
            titles: yield* titlesOnThisHost(query.threads ?? []),
          }).pipe(Effect.provideService(ServerSecretStore, secrets)),
          { headers: { "cache-control": "no-store" } },
        );
      }).pipe(Effect.orElseSucceed(() => denied)),
    );
  }),
);

const requestSnapshot = Effect.fn("BanneretOwnerConfirmation.requestSnapshot")(function* (
  links: PeerLinks.PeerLinks["Service"],
  from: EnvironmentId,
  to: EnvironmentId,
  key: string,
  threads?: ReadonlyArray<ThreadId>,
) {
  if (!(yield* hasOutgoingFullLink(links, to))) return;
  const destination = yield* links.resolve(to);
  if (destination.link.access !== "full-access") return;
  const query = {
    from,
    to,
    nonce: NodeCrypto.randomUUID(),
    expiresAt: (yield* Clock.currentTimeMillis) + 30_000,
    ...(threads && { threads }),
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
  if (!signed || !verifyOwnerConfirmation(signed.payload, signed.signature, key)) return;
  const claims = decodeResponse(signed.payload).valueOrUndefined;
  if (
    !claims ||
    claims.from !== from ||
    claims.to !== to ||
    claims.nonce !== query.nonce ||
    claims.expiresAt !== query.expiresAt ||
    claims.expiresAt <= (yield* Clock.currentTimeMillis)
  )
    return;
  if (claims.linkExpiresAt !== undefined)
    yield* links.recordExpiry(to, DateTime.makeUnsafe(claims.linkExpiresAt));
  return claims;
});

const pullConfirmations = Effect.fn("BanneretOwnerConfirmation.pull")(function* (
  links: PeerLinks.PeerLinks["Service"],
  from: EnvironmentId,
  to: EnvironmentId,
  key: string,
) {
  const claims = yield* requestSnapshot(links, from, to, key);
  if (!claims) return;
  yield* updatePersonDevices((state) =>
    Effect.gen(function* () {
      const rows = yield* confirmationIdentities();
      if (
        !confirmedPeerIdentity(rows, state, to, undefined, key) ||
        !(yield* hasOutgoingFullLink(links, to))
      )
        return { value: undefined };
      const next = applyOwnerConfirmations(
        state,
        rows,
        new Map(claims.identities.map(({ identity, host }) => [identity, host])),
        claims.nonce,
      );
      return { ...(next && { next }), value: undefined };
    }),
  );
});

export const syncOwnerConfirmations = Effect.fn("BanneretOwnerConfirmation.sync")(function* () {
  if (!(yield* ownerLinkEnabled)) return;
  const state = yield* readPersonDevices;
  if (!state?.confirmed.length) return;
  const links = yield* PeerLinks.PeerLinks;
  const here = yield* (yield* ServerEnvironmentIdentity).getEnvironmentId;
  const database = yield* SqlClient.SqlClient;
  const rows = yield* confirmationIdentities().pipe(
    Effect.provideService(SqlClient.SqlClient, database),
  );
  const peers = new Map(
    rows.flatMap((row) =>
      row.host && row.host.environmentId !== here && state.confirmed.includes(row.sessionId)
        ? [[row.host.environmentId, row.host.key] as const]
        : [],
    ),
  );
  yield* Effect.forEach(
    peers,
    ([environment, key]) =>
      pullConfirmations(links, here, environment, key).pipe(
        Effect.provideService(SqlClient.SqlClient, database),
        Effect.timeoutOption("15 seconds"),
        Effect.ignore,
      ),
    { concurrency: 3, discard: true },
  );
});

export const readOwnerThreadTitles = Effect.fn("BanneretOwnerConfirmation.readRemoteTitles")(
  function* (to: EnvironmentId, publicKey: string, threadIds: ReadonlyArray<ThreadId>) {
    if (!(yield* resolveWorkspacePolicy("deviceConfirmation", { environmentId: to })))
      return undefined;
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
    const key = confirmedPeerIdentity(
      yield* confirmationIdentities(),
      state,
      to,
      undefined,
      publicKey,
    );
    if (!key) return undefined;
    return yield* requestSnapshot(links, yield* identity.getEnvironmentId, to, key, threadIds).pipe(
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
