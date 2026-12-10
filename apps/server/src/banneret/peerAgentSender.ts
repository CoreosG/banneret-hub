import type { EnvironmentId } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import { HttpClientRequest, HttpServerRequest } from "effect/http";
import * as Option from "effect/Option";
import type { McpClientCaller } from "../mcp/McpInvocationContext.ts";
import { MODE_LIMIT_HEADER, SENDER_THREAD_HEADER } from "../mcp/McpInvocationContext.ts";
import { linkedOrchestratorDevices } from "./peerLinkEnvironment.ts";
import { signLinkedAgentSender, verifyLinkedAgentSender } from "./linkedOrchestratorProof.ts";
import { payloadHash } from "./sensitiveActions.ts";

const PROOF_HEADER = "t3-peer-agent-proof";
const proofPattern = /^(\d{1,15})\.([A-Za-z0-9_-]{86})$/;
const lifetime = 30_000;

function senderPayload(
  destination: EnvironmentId,
  headers: Readonly<Record<string, string | undefined>>,
  text: string,
  expiresAt: number,
) {
  const { authorization, [SENDER_THREAD_HEADER]: sender, ["mcp-session-id"]: session } = headers;
  if (!authorization || !sender || !session) return undefined;
  return JSON.stringify([
    destination,
    payloadHash(authorization),
    session,
    sender,
    headers[MODE_LIMIT_HEADER] ?? null,
    payloadHash(text),
    expiresAt,
  ]);
}

export const signPeerAgentRequest = Effect.fn("Banneret.signPeerAgentRequest")(function* (
  request: HttpClientRequest.HttpClientRequest,
  destination: EnvironmentId,
) {
  if (request.body._tag !== "Uint8Array") return request;
  const expiresAt = (yield* Clock.currentTimeMillis) + lifetime;
  const payload = senderPayload(
    destination,
    request.headers,
    new TextDecoder().decode(request.body.body),
    expiresAt,
  );
  if (payload === undefined) return request;
  const signature = yield* signLinkedAgentSender(payload);
  return HttpClientRequest.setHeader(request, PROOF_HEADER, `${expiresAt}.${signature}`);
});

// A valid wait can outlast the signature's admission window. Link confirmation and liveness
// are still checked on every use of the admitted identity.
const admitted = new WeakMap<HttpServerRequest.HttpServerRequest, string>();

export const isPairedAgentSender = Effect.fn("Banneret.isPairedAgentSender")(
  function* (link: McpClientCaller, destination: EnvironmentId) {
    if (!link.linked || link.access !== "full-access" || !link.senderThread) return false;
    const request = Option.getOrUndefined(
      yield* Effect.serviceOption(HttpServerRequest.HttpServerRequest),
    );
    if (!request) return false;
    const key = JSON.stringify([link.sessionId, destination, link.senderThread]);
    if (admitted.get(request) === key) return true;
    const proof = request.headers[PROOF_HEADER]?.match(proofPattern);
    if (!proof) return false;
    const expiresAt = Number(proof[1]);
    const now = yield* Clock.currentTimeMillis;
    if (expiresAt <= now || expiresAt > now + lifetime + 5_000) return false;
    const [paired] = yield* linkedOrchestratorDevices(link.sessionId);
    if (!paired?.publicKey || paired.environmentId !== link.senderThread.environmentId)
      return false;
    const text = yield* request.text;
    const payload = senderPayload(destination, request.headers, text, expiresAt);
    if (!payload || !verifyLinkedAgentSender(payload, proof[2]!, paired.publicKey)) return false;
    admitted.set(request, key);
    return true;
  },
  Effect.orElseSucceed(() => false),
);
