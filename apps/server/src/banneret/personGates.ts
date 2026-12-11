// Banneret Hub: handlers that overlay the person check on calls whose own modules know no session. A seat
// request decision and a feature preference are the person's, so a session that does not count is refused.
import {
  BANNERET_RELAY_WS_METHODS,
  BanneretFeatureError,
  type BanneretFeatureChoice,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { WorkspacePolicyContext } from "./workspacePolicy.ts";
import { PERSONAL_KEY } from "./OrchestratorScope.ts";
import * as Features from "./Features.ts";
import * as Enrolment from "./relay/Enrolment.ts";
import { personalPoolHandlers } from "./sandbox/PersonalPool.ts";
import { controlSetting } from "./sandbox/control.ts";
import { sandboxChatHandler } from "./sandbox/OutsideChat.ts";

export const personGatedHandlers = (
  person: Effect.Effect<boolean>,
  settingsWriter: Effect.Effect<boolean> = person,
) => ({
  ...Enrolment.seatRequestHandlers(person),
  ...Enrolment.personalPoolHandlers(person),
  ...personalPoolHandlers(person),
  [BANNERET_RELAY_WS_METHODS.sandboxControl]: controlSetting(
    person,
    Enrolment.companySandboxControl,
  ),
  [BANNERET_RELAY_WS_METHODS.sandboxConnect]: Enrolment.sandboxConnectHandler(person),
  [BANNERET_RELAY_WS_METHODS.sandboxChat]: sandboxChatHandler(person),
  [BANNERET_RELAY_WS_METHODS.sandbox]: (input: Parameters<typeof Enrolment.sandboxBooking>[0]) =>
    Enrolment.sandboxBooking(input, person),
  "server.banneretFeaturesSet": (choice: BanneretFeatureChoice) =>
    Effect.flatMap(
      settingsWriter.pipe(
        Effect.provideService(
          WorkspacePolicyContext,
          // No workspace id is Default, which no company's safeguards reach.
          { workspaceId: choice.workspaceId ?? PERSONAL_KEY },
        ),
      ),
      (is) =>
        is
          ? Features.rpcHandlers["server.banneretFeaturesSet"](choice)
          : Effect.fail(
              new BanneretFeatureError({
                message: "Only a confirmed device of the person can change feature settings.",
              }),
            ),
    ),
});
