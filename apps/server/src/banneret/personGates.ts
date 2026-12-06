// Banneret Hub: handlers that overlay the person check on calls whose own modules know no session. A seat
// request decision and a feature preference are the person's, so a session that does not count is refused.
import { BanneretFeatureError, type BanneretFeatureChoice } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as Features from "./Features.ts";
import * as Enrolment from "./relay/Enrolment.ts";

export const personGatedHandlers = (person: Effect.Effect<boolean>) => ({
  ...Enrolment.seatRequestHandlers(person),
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
