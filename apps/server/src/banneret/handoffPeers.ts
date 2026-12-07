import type { ExecutionEnvironmentDescriptor } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { FetchHttpClient } from "effect/http";
import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import { toolkitRegistration } from "../mcp/McpHttpServer.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { sensitiveTools } from "./agents/mcp.ts";
import { peerApprovalHandlers, peerApprovalToolkit } from "./peerApproval.ts";
import { layer as guardedClient } from "./peerSensitiveDispatch.ts";
import { registerSensitiveCards } from "./sensitiveCards.ts";

const approve = (environment: ExecutionEnvironmentDescriptor) =>
  Layer.effectDiscard(registerSensitiveCards(environment.environmentId, (card) => card.approve));

type PeerFixtures = typeof import("../peer/PeerLinks.testkit.ts");

const linking = (peers: PeerFixtures, environment: ExecutionEnvironmentDescriptor) =>
  Layer.merge(guardedClient, approve(environment)).pipe(
    Layer.provideMerge(peers.layerLinkingEnvironment(environment)),
    Layer.provide(
      Layer.merge(
        FetchHttpClient.layer,
        Layer.succeed(ServerEnvironmentIdentity, {
          getEnvironmentId: Effect.succeed(environment.environmentId),
        }),
      ),
    ),
  );

const serve = <E, R, E2, R2>(
  peers: PeerFixtures,
  environment: ExecutionEnvironmentDescriptor,
  tools: Layer.Layer<never, E, R>,
  routes?: Layer.Layer<never, E2, R2>,
) =>
  peers.servePeer(
    environment,
    Layer.mergeAll(
      tools,
      sensitiveTools,
      approve(environment),
      toolkitRegistration(peerApprovalToolkit, peerApprovalHandlers).pipe(
        Layer.provide(Layer.mock(ThreadManagementService)({})),
      ),
    ),
    routes,
  );

export const handoffPeers = (peers: PeerFixtures) => ({
  ...peers,
  layerLinkingEnvironment: (environment: ExecutionEnvironmentDescriptor) =>
    linking(peers, environment),
  servePeer: <E, R, E2 = never, R2 = never>(
    environment: ExecutionEnvironmentDescriptor,
    tools: Layer.Layer<never, E, R>,
    routes?: Layer.Layer<never, E2, R2>,
  ) => serve(peers, environment, tools, routes),
});
