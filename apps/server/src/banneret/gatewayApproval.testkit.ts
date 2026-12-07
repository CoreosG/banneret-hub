import { EnvironmentId } from "@t3tools/contracts";
import * as Layer from "effect/Layer";
import * as McpGatewayHttp from "../mcp/McpGatewayHttp.ts";
import { registerSensitiveCards } from "./sensitiveCards.ts";

export const layer = McpGatewayHttp.layer.pipe(
  Layer.provide(
    Layer.effectDiscard(
      registerSensitiveCards(
        EnvironmentId.make("environment:gateway-test"),
        (card) => card.approve,
      ),
    ),
  ),
);
