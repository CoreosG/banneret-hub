import { managedCapabilityDenial } from "@t3tools/contracts";
import { resolveWorkspacePolicy } from "./workspacePolicy.ts";
import { PeerLinkClientPairingRequest, type EnvironmentId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as ByteSize from "effect/ByteSize";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import {
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
  HttpIncomingMessage,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import { EnvironmentAuth, type McpClientSession } from "../auth/EnvironmentAuth.ts";
import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import {
  peerPairingApprovalPath,
  peerPairingDispatch,
  peerPairingPath,
} from "./httpDispatchCatalog.ts";
import {
  consumePeerWriteProof,
  issuePeerWriteProof,
  peerApprovalHeader,
  PeerWriteProof,
} from "./peerApproval.ts";
import { sensitiveApprovalRequired } from "./sensitiveActions.ts";
import { requestSensitiveDispatch } from "./sensitiveCards.ts";

const decodePairing = Schema.decodeUnknownOption(PeerLinkClientPairingRequest);
const decodeProof = Schema.decodeUnknownOption(PeerWriteProof);
const headers = { "cache-control": "no-store", pragma: "no-cache" };
const refused = HttpServerResponse.jsonUnsafe(
  { message: sensitiveApprovalRequired },
  { status: 403, headers },
);

const pairingBinding = (
  here: EnvironmentId,
  caller: McpClientSession,
  pairing: PeerLinkClientPairingRequest,
) => ({
  here,
  surface: "http",
  route: peerPairingDispatch,
  link: caller.sessionId,
  pairing,
});

const peerCaller = (
  auth: EnvironmentAuth["Service"],
  request: HttpServerRequest.HttpServerRequest,
) =>
  request.headers.origin !== undefined
    ? Effect.succeedNone
    : auth
        .authenticateMcpClient(request)
        .pipe(
          Effect.option,
          Effect.map(Option.filter((caller) => caller.peerLink && caller.access === "full-access")),
        );

export const admitPeerPairing = Effect.fnUntraced(function* (
  here: EnvironmentId,
  auth: EnvironmentAuth["Service"],
  request: HttpServerRequest.HttpServerRequest,
  payload: unknown,
) {
  const caller = yield* peerCaller(auth, request);
  const pairing = decodePairing(payload);
  if (Option.isNone(caller) || Option.isNone(pairing)) return false;
  if (
    !(yield* resolveWorkspacePolicy("approvals", {
      environmentId: here,
      sessionId: caller.value.sessionId,
    }))
  )
    return true;
  return yield* consumePeerWriteProof(
    pairingBinding(here, caller.value, pairing.value),
    request.headers[peerApprovalHeader],
  ).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );
});

export const peerPairingApprovalRoute = HttpRouter.add("POST", peerPairingApprovalPath, (request) =>
  Effect.gen(function* () {
    const auth = yield* EnvironmentAuth;
    const settings = yield* ServerSettingsService;
    const caller = yield* peerCaller(auth, request);
    if (Option.isNone(caller)) return refused;
    const linkedEnvironmentsEnabled =
      managedCapabilityDenial(settings.managedPolicy, "linkedEnvironments") === undefined;
    const ceiling = settings.managedPolicy?.limits?.maxRuntimeMode;
    if (!linkedEnvironmentsEnabled || (ceiling !== undefined && ceiling !== "full-access"))
      return refused;
    const pairing = decodePairing(
      yield* request.json.pipe(
        Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.mebibytes(1)),
      ),
    );
    if (Option.isNone(pairing)) return refused;
    const here = yield* (yield* ServerEnvironmentIdentity).getEnvironmentId;
    const binding = pairingBinding(here, caller.value, pairing.value);
    const approval = yield* requestSensitiveDispatch(here, {
      surface: "http",
      name: peerPairingDispatch,
      title: "Issue a pairing credential for a linked environment",
      target: {
        link: caller.value.label,
        linkSession: caller.value.sessionId,
        pairing: pairing.value,
      },
    });
    if (!approval) return refused;
    const fresh = yield* peerCaller(auth, request);
    if (Option.isNone(fresh) || fresh.value.sessionId !== caller.value.sessionId) return refused;
    return HttpServerResponse.jsonUnsafe(yield* issuePeerWriteProof(binding), { headers });
  }).pipe(
    Effect.catchTags({
      ApprovalWaitTimedOut: (error) =>
        Effect.succeed(
          HttpServerResponse.jsonUnsafe({ message: error.message }, { status: 408, headers }),
        ),
    }),
    Effect.orElseSucceed(() => refused),
  ),
);

export const pairingTransport = Layer.effect(
  HttpClient.HttpClient,
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    return HttpClient.transform(client, (send, request) =>
      Effect.gen(function* () {
        const url = new URL(request.url);
        if (
          request.method !== "POST" ||
          url.pathname !== peerPairingPath ||
          !(yield* resolveWorkspacePolicy("approvals"))
        )
          return yield* send;
        url.pathname = peerPairingApprovalPath;
        // Older peers have no preparation endpoint. Never send the mint request to one.
        const offered = yield* client.execute(HttpClientRequest.setUrl(request, url.toString()));
        if (offered.status !== 200) return offered;
        const proof = decodeProof(yield* offered.json);
        if (Option.isNone(proof))
          return HttpClientResponse.fromWeb(request, new Response(null, { status: 403 }));
        return yield* client
          .execute(HttpClientRequest.setHeader(request, peerApprovalHeader, proof.value.proof))
          .pipe(
            Effect.timeoutOption(PeerLinks.probeTimeout(request.url)),
            Effect.map(
              Option.getOrElse(() =>
                HttpClientResponse.fromWeb(request, new Response(null, { status: 503 })),
              ),
            ),
          );
      }),
    );
  }),
);
