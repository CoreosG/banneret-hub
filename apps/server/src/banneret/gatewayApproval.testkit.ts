import { EnvironmentId } from "@t3tools/contracts";
import * as Layer from "effect/Layer";
import { registerSensitiveCards } from "./sensitiveCards.ts";

export const withFixtureApproval = (gateway: typeof import("../mcp/McpGatewayHttp.ts")) => ({
  ...gateway,
  layer: gateway.layer.pipe(
    Layer.provide(
      Layer.effectDiscard(
        registerSensitiveCards(
          EnvironmentId.make("environment:gateway-test"),
          (card) => card.approve,
        ),
      ),
    ),
  ),
});
