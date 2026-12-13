import { managedCapabilityDenial } from "@t3tools/contracts";
import {
  BanneretActiveThreads,
  BANNERET_RELAY_FEED_WS_METHODS,
  type EnvironmentId,
  type BanneretLinkedAgentActivity,
} from "@t3tools/contracts";
import * as ByteSize from "effect/ByteSize";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpIncomingMessage,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import { EnvironmentAuth } from "../auth/EnvironmentAuth.ts";
import { ServerSecretStore } from "../auth/ServerSecretStore.ts";
import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import { LINK_EXPIRES_AT_HEADER } from "../mcp/McpInvocationContext.ts";
import { PeerLinks } from "../peer/PeerLinks.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { readActiveAgentThreads } from "./activeAgentThreads.ts";
import { linkedAgentActivityPath } from "./httpDispatchCatalog.ts";
import { signOwnerConfirmation, verifyOwnerConfirmation } from "./linkedOrchestratorProof.ts";
import { confirmedIncomingDevice, isUnconfirmedLink } from "./personSession.ts";
import { UnconfirmedCaller } from "./deviceGate.ts";

const noStore = { "cache-control": "no-store" };
const denied = HttpServerResponse.empty({ status: 403, headers: noStore });
const decodeActivity = Schema.decodeUnknownEffect(
  Schema.Struct({
    threads: BanneretActiveThreads,
  }),
);

const proofHeader = "x-api-key";
const lifetimeMs = 30_000;
// This domain and shape cannot be decoded as an owner-confirmation challenge.
const signedActivity = (to: EnvironmentId, authorization: string, expiresAt: number) =>
  JSON.stringify(["banneret-linked-agent-activity-v1", to, authorization, expiresAt]);

const isSignedOwnerRead = Effect.fnUntraced(function* (
  sessionId: string,
  headers: HttpServerRequest.HttpServerRequest["headers"],
) {
  const proof = /^(\d{13})\.([a-zA-Z0-9_-]{86})$/.exec(headers[proofHeader] ?? "");
  const authorization = headers.authorization;
  if (!proof || !authorization) return false;
  const expiresAt = Number(proof[1]);
  const now = yield* Clock.currentTimeMillis;
  if (expiresAt <= now || expiresAt > now + lifetimeMs + 5_000) return false;
  const sql = (yield* Effect.serviceOption(SqlClient.SqlClient)).valueOrUndefined;
  if (!sql) return false;
  const device = yield* confirmedIncomingDevice(sessionId).pipe(
    Effect.provideService(SqlClient.SqlClient, sql),
  );
  if (!device?.publicKey || !device.fullAccess) return false;
  const here = yield* (yield* ServerEnvironmentIdentity).getEnvironmentId;
  return verifyOwnerConfirmation(
    signedActivity(here, authorization, expiresAt),
    proof[2]!,
    device.publicKey,
  );
});

export const linkedAgentActivityRoute = HttpRouter.add(
  "GET",
  linkedAgentActivityPath,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    if (request.headers.origin !== undefined) return denied;
    const settings = yield* ServerSettingsService;
    if (managedCapabilityDenial(settings.managedPolicy, "linkedEnvironments") !== undefined)
      return denied;
    const caller = yield* (yield* EnvironmentAuth).authenticateMcpClient(request);
    if (!caller.peerLink) return denied;
    const ceiling = settings.managedPolicy?.limits?.maxRuntimeMode;
    const owner =
      caller.access === "full-access" &&
      (ceiling === undefined || ceiling === "full-access") &&
      (yield* isSignedOwnerRead(caller.sessionId, request.headers));
    const environmentId = yield* (yield* ServerEnvironmentIdentity).getEnvironmentId;
    const device = yield* Effect.context<Effect.Services<ReturnType<typeof isUnconfirmedLink>>>();
    const threads = yield* readActiveAgentThreads({
      sessionId: caller.sessionId,
      environmentId,
      access: caller.access,
      owner,
    }).pipe(
      Effect.provideService(
        UnconfirmedCaller,
        isUnconfirmedLink(caller.sessionId).pipe(Effect.provideContext(device)),
      ),
    );
    if (threads === undefined) return denied;
    return HttpServerResponse.jsonUnsafe(
      { threads },
      {
        headers: {
          ...noStore,
          ...(caller.linkExpiresAt && {
            [LINK_EXPIRES_AT_HEADER]: DateTime.formatIso(caller.linkExpiresAt),
          }),
        },
      },
    );
  }).pipe(Effect.orElseSucceed(() => denied)),
);

const readPeer = Effect.fn("BanneretAgentActivity.readPeer")(function* (
  peers: PeerLinks["Service"],
  http: HttpClient.HttpClient,
  environmentId: EnvironmentId,
  secrets: ServerSecretStore["Service"] | undefined,
) {
  const destination = yield* peers.resolve(environmentId);
  const expiresAt = (yield* Clock.currentTimeMillis) + lifetimeMs;
  const proof =
    !secrets || destination.link.access !== "full-access"
      ? undefined
      : yield* signOwnerConfirmation(
          signedActivity(environmentId, `Bearer ${destination.token}`, expiresAt),
        ).pipe(
          Effect.provideService(ServerSecretStore, secrets),
          Effect.orElseSucceed(() => undefined),
        );
  const reply = yield* http
    .execute(
      HttpClientRequest.get(new URL(linkedAgentActivityPath, destination.url)).pipe(
        HttpClientRequest.bearerToken(destination.token),
        HttpClientRequest.setHeaders(
          proof === undefined ? {} : { [proofHeader]: `${expiresAt}.${proof}` },
        ),
      ),
    )
    .pipe(Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }));
  if (reply.status !== 200) return undefined;
  const activity = yield* reply.json.pipe(
    Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.mebibytes(1)),
    Effect.flatMap(decodeActivity),
  );
  const expiry = reply.headers[LINK_EXPIRES_AT_HEADER];
  if (expiry !== undefined) {
    const renewed = DateTime.make(expiry);
    if (renewed._tag === "Some")
      yield* peers.recordExpiry(environmentId, DateTime.toUtc(renewed.value));
  }
  return activity.threads;
});

export class LinkedAgentActivity extends Context.Reference<
  Stream.Stream<BanneretLinkedAgentActivity>
>("banneret/LinkedAgentActivity", { defaultValue: () => Stream.empty }) {}

export const makeLinkedAgentActivity = Effect.gen(function* () {
  const peers = (yield* Effect.serviceOption(PeerLinks)).valueOrUndefined;
  const http = (yield* Effect.serviceOption(HttpClient.HttpClient)).valueOrUndefined;
  const secrets = (yield* Effect.serviceOption(ServerSecretStore)).valueOrUndefined;
  const knownHosts = yield* Ref.make<BanneretLinkedAgentActivity>([]);
  const snapshot = Effect.gen(function* () {
    if (!peers || !http || peers.disabled !== undefined) return [];
    const links = yield* peers.names;
    yield* Ref.set(
      knownHosts,
      links.map((link) => ({ ...link, threads: [] })),
    );
    return yield* Effect.forEach(
      links,
      ({ environmentId, label }) =>
        readPeer(peers, http, environmentId, secrets).pipe(
          Effect.timeout("4 seconds"),
          Effect.orElseSucceed(() => undefined),
          Effect.map((threads) => ({ environmentId, label, threads: threads ?? [] })),
        ),
      { concurrency: 6 },
    );
  }).pipe(Effect.catch(() => Ref.get(knownHosts)));
  return yield* Stream.fromEffectSchedule(snapshot, Schedule.spaced("10 seconds")).pipe(
    Stream.share({ capacity: 1, strategy: "sliding", replay: 1 }),
  );
});

export const linkedAgentActivityHandlers = Effect.fnUntraced(function* (
  person: Effect.Effect<boolean>,
) {
  const shared = yield* LinkedAgentActivity;
  return {
    [BANNERET_RELAY_FEED_WS_METHODS.linkedAgentActivity]: () =>
      Stream.unwrap(
        person.pipe(
          Effect.map((verified) =>
            verified
              ? shared.pipe(
                  Stream.mapEffect((snapshot) =>
                    Effect.map(person, (allowed) => (allowed ? snapshot : null)),
                  ),
                  Stream.takeUntil((snapshot) => snapshot === null),
                  Stream.map((snapshot) => snapshot ?? []),
                  Stream.changesWith(
                    (previous, next) => JSON.stringify(previous) === JSON.stringify(next),
                  ),
                )
              : Stream.make([]),
          ),
        ),
      ),
  };
});
