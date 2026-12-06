// Banneret Hub: handlers that overlay the person check on calls whose own modules know no session. A seat
// request decision and a feature preference are the person's, so a session that does not count is refused.
import {
  BANNERET_RELAY_WS_METHODS,
  BanneretFeatureError,
  BanneretRelayError,
  type BanneretFeatureChoice,
  type PoolFounderAction,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as Features from "./Features.ts";
import * as Enrolment from "./relay/Enrolment.ts";

export const personGatedHandlers = (person: Effect.Effect<boolean>) => ({
  // Reading the pool administrator's view is open to a signed-in client; deciding is not.
  [BANNERET_RELAY_WS_METHODS.poolFounder]: (input: {
    relayOrigin: string;
    action?: PoolFounderAction | undefined;
  }) =>
    input.action === undefined
      ? Enrolment.rpcHandlers[BANNERET_RELAY_WS_METHODS.poolFounder](input)
      : Effect.flatMap(person, (is) =>
          is
            ? Enrolment.rpcHandlers[BANNERET_RELAY_WS_METHODS.poolFounder](input)
            : Effect.fail(
                new BanneretRelayError({
                  message: "Only a confirmed device of the person can decide a seat request.",
                }),
              ),
        ),
  "server.banneretFeaturesSet": (choice: BanneretFeatureChoice) =>
    Effect.flatMap(person, (is) =>
      is
        ? Features.rpcHandlers["server.banneretFeaturesSet"](choice)
        : Effect.fail(
            new BanneretFeatureError({
              message: "Only a confirmed device of the person can change feature settings.",
            }),
          ),
    ),
});
