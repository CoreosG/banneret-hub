import { resolveWorkspacePolicy } from "./workspacePolicy.ts";
import { OrchestratorMcpFailure, type EnvironmentId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { HttpClient, HttpClientRequest } from "effect/http";
import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import { PeerLinks } from "../peer/PeerLinks.ts";
import { isDeviceConfirmationResponse, unconfirmedPeer } from "./deviceConfirmationRefusal.ts";
import { makeSensitiveCompletion, requestSensitiveDispatch } from "./sensitiveCards.ts";
import { dispatchKind, knownDispatch, sensitiveApprovalRequired } from "./sensitiveActions.ts";
import {
  peerApprovalHeader,
  peerApprovalNeeded,
  PeerApprovalPhase,
  peerPrepareTool,
  PeerWriteProof,
} from "./peerApproval.ts";
import { peerSenderCredential } from "./peerSenderIdentity.ts";

const PeerDispatchRequest = Context.Reference<{
  readonly headers: Readonly<Record<string, string>>;
  readonly markUnconfirmed: () => void;
}>("banneret/PeerDispatchRequest", {
  defaultValue: () => ({ headers: {}, markUnconfirmed: () => {} }),
});

type PeerCall = PeerMcpClient.PeerMcpClient["Service"]["call"];

const guardPeerDispatch =
  (here: EnvironmentId, raw: PeerCall, links: PeerLinks["Service"]): PeerCall =>
  (input) => {
    const senderHeaders = input.sender
      ? peerSenderCredential(input.environmentId, input.sender)
      : {};
    const call: PeerCall = (snapshot) =>
      Effect.suspend(() => {
        let unconfirmed = false;
        return raw(snapshot).pipe(
          Effect.provideService(PeerDispatchRequest, {
            headers: senderHeaders,
            markUnconfirmed: () => {
              unconfirmed = true;
            },
          }),
          Effect.catch((failure) => {
            if (!unconfirmed) return Effect.fail(failure);
            return Effect.gen(function* () {
              const { environmentId } = snapshot;
              const link = yield* links
                .get(environmentId)
                .pipe(Effect.orElseSucceed(() => Option.none()));
              const machine = Option.map(link, (value) => value.label);
              yield* links.recordOutcome(environmentId, { error: null });
              return yield* unconfirmedPeer(Option.getOrElse(machine, () => "the linked machine"));
            });
          }),
        );
      });
    const kind = dispatchKind("peer", input.tool, input.arguments);
    if (kind === "read" || kind === "safe" || kind === "attested") return call(input);
    return Effect.gen(function* () {
      if (!knownDispatch("peer", input.tool))
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: sensitiveApprovalRequired,
        });
      const sourceRequiresApproval = yield* resolveWorkspacePolicy("approvals", {
        environmentId: here,
        ...(input.sender && { threadId: input.sender.threadId }),
      });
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
      const preparedCall = Effect.gen(function* () {
        const { proof } = yield* call({
          ...snapshot,
          tool: peerPrepareTool,
          arguments: { tool, arguments: args },
          success: PeerWriteProof,
        });
        return yield* call(snapshot).pipe(Effect.provideService(PeerApprovalPhase, proof));
      });
      if (!sourceRequiresApproval)
        return yield* call(snapshot).pipe(
          Effect.catchIf(
            (failure) =>
              failure.code === "invalid_request" && failure.message === peerApprovalNeeded,
            () => preparedCall,
          ),
        );
      const outcome = yield* makeSensitiveCompletion;
      return yield* Effect.gen(function* () {
        const approved = yield* requestSensitiveDispatch(here, {
          surface: "peer",
          name: tool,
          ...(sender ? { threadId: sender.threadId } : {}),
          title: `Linked environment · ${tool}`,
          target: { environmentId, arguments: args, limits, sender },
          completion: outcome.completion,
        }).pipe(
          Effect.mapError(
            (error) =>
              new OrchestratorMcpFailure({ code: "capability_denied", message: error.message }),
          ),
        );
        if (!approved) {
          return yield* new OrchestratorMcpFailure({
            code: "capability_denied",
            message: sensitiveApprovalRequired,
          });
        }
        return yield* preparedCall;
      }).pipe(outcome.observe(() => null));
    });
  };

const guardLayer = Layer.effect(
  PeerMcpClient.PeerMcpClient,
  Effect.gen(function* () {
    const peer = yield* PeerMcpClient.PeerMcpClient;
    const here = yield* (yield* ServerEnvironmentIdentity).getEnvironmentId;
    return PeerMcpClient.PeerMcpClient.of({
      call: guardPeerDispatch(here, peer.call, yield* PeerLinks),
    });
  }),
);

const approvalTransport = Layer.effect(
  HttpClient.HttpClient,
  HttpClient.HttpClient.pipe(
    Effect.map((client) =>
      client.pipe(
        HttpClient.mapRequestEffect((request) =>
          Effect.gen(function* () {
            if (!request.headers["mcp-session-id"]) return request;
            const proof = yield* PeerApprovalPhase;
            return HttpClientRequest.setHeaders(request, {
              ...(yield* PeerDispatchRequest).headers,
              ...(proof === undefined ? {} : { [peerApprovalHeader]: proof }),
            });
          }),
        ),
        HttpClient.tap((response) =>
          Effect.gen(function* () {
            if (response.status === 403 && (yield* isDeviceConfirmationResponse(response))) {
              (yield* PeerDispatchRequest).markUnconfirmed();
            }
          }),
        ),
      ),
    ),
  ),
);

export const layer = guardLayer.pipe(
  Layer.provide(PeerMcpClient.layer.pipe(Layer.provide(approvalTransport))),
);
