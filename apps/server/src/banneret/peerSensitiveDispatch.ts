import { OrchestratorMcpFailure, type EnvironmentId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpClient, HttpClientRequest } from "effect/http";
import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import { requestSensitiveDispatch } from "./sensitiveCards.ts";
import { dispatchKind, sensitiveApprovalRequired } from "./sensitiveActions.ts";
import {
  peerApprovalHeader,
  PeerApprovalPhase,
  peerPrepareTool,
  PeerWriteProof,
} from "./peerApproval.ts";
import { peerSenderCredential } from "./peerSenderIdentity.ts";

const PeerSenderHeaders = Context.Reference<Readonly<Record<string, string>>>(
  "banneret/PeerSenderHeaders",
  { defaultValue: () => ({}) },
);

type PeerCall = PeerMcpClient.PeerMcpClient["Service"]["call"];

/** All writes from this Hub go through the same gate, including background jobs without a thread. */
const guardPeerDispatch =
  (here: EnvironmentId, raw: PeerCall): PeerCall =>
  (input) => {
    const senderHeaders = input.sender
      ? peerSenderCredential(input.environmentId, input.sender)
      : {};
    const call: PeerCall = (snapshot) =>
      raw(snapshot).pipe(Effect.provideService(PeerSenderHeaders, senderHeaders));
    const kind = dispatchKind("peer", input.tool, input.arguments);
    if (kind === "read" || kind === "attested") return call(input);
    return Effect.gen(function* () {
      const args = structuredClone(input.arguments);
      const limits = { ...input.limits };
      const { tool, environmentId } = input;
      const sender = input.sender ? { ...input.sender } : undefined;
      const snapshot = {
        ...input,
        tool,
        environmentId,
        arguments: args,
        limits,
        ...(sender ? { sender } : {}),
      };
      const approved = yield* requestSensitiveDispatch(here, {
        surface: "peer",
        name: tool,
        ...(sender ? { threadId: sender.threadId } : {}),
        title: `Linked environment · ${tool}`,
        target: { environmentId, arguments: args, limits, sender },
      });
      if (!approved) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: sensitiveApprovalRequired,
        });
      }
      const { proof } = yield* call({
        ...snapshot,
        tool: peerPrepareTool,
        arguments: { tool, arguments: args },
        success: PeerWriteProof,
      });
      return yield* call(snapshot).pipe(Effect.provideService(PeerApprovalPhase, proof));
    });
  };

const guardLayer = Layer.effect(
  PeerMcpClient.PeerMcpClient,
  Effect.gen(function* () {
    const peer = yield* PeerMcpClient.PeerMcpClient;
    const here = yield* (yield* ServerEnvironmentIdentity).getEnvironmentId;
    return PeerMcpClient.PeerMcpClient.of({ call: guardPeerDispatch(here, peer.call) });
  }),
);

const approvalTransport = Layer.effect(
  HttpClient.HttpClient,
  Effect.map(
    HttpClient.HttpClient,
    HttpClient.mapRequestEffect((request) =>
      Effect.gen(function* () {
        if (!request.headers["mcp-session-id"]) return request;
        const proof = yield* PeerApprovalPhase;
        return HttpClientRequest.setHeaders(request, {
          ...(yield* PeerSenderHeaders),
          ...(proof === undefined ? {} : { [peerApprovalHeader]: proof }),
        });
      }),
    ),
  ),
);

export const layer = guardLayer.pipe(
  Layer.provide(PeerMcpClient.layer.pipe(Layer.provide(approvalTransport))),
);
