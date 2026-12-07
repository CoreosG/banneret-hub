import { OrchestratorMcpFailure, type EnvironmentId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import { requestSensitiveDispatch } from "./sensitiveCards.ts";
import { dispatchKind, sensitiveApprovalRequired } from "./sensitiveActions.ts";

type PeerCall = PeerMcpClient.PeerMcpClient["Service"]["call"];

/** All writes from this Hub go through the same gate, including background jobs without a thread. */
export const guardPeerDispatch =
  (here: EnvironmentId, call: PeerCall): PeerCall =>
  (input) => {
    if (dispatchKind("peer", input.tool, input.arguments) === "read") return call(input);
    return Effect.gen(function* () {
      const args = structuredClone(input.arguments);
      const limits = { ...input.limits };
      const { tool, environmentId } = input;
      const approved = yield* requestSensitiveDispatch(here, {
        surface: "peer",
        name: tool,
        ...(input.sender ? { threadId: input.sender.threadId } : {}),
        title: `Linked environment · ${tool}`,
        target: { environmentId, arguments: args, limits },
      });
      if (!approved) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: sensitiveApprovalRequired,
        });
      }
      return yield* call({ ...input, tool, environmentId, arguments: args, limits });
    });
  };

export const layer = Layer.effect(
  PeerMcpClient.PeerMcpClient,
  Effect.gen(function* () {
    const peer = yield* PeerMcpClient.PeerMcpClient;
    const here = yield* (yield* ServerEnvironmentIdentity).getEnvironmentId;
    return PeerMcpClient.PeerMcpClient.of({ call: guardPeerDispatch(here, peer.call) });
  }),
).pipe(Layer.provide(PeerMcpClient.layer));
