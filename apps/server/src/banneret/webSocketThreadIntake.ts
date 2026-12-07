import type { EnvironmentAuthorizationError } from "@t3tools/contracts";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { EnvironmentAuth, type AuthenticatedSession } from "../auth/EnvironmentAuth.ts";
import type * as Intake from "../orchestration-v2/ThreadMessageIntake.ts";
import { withCreationProvenance } from "../orchestration-v2/ThreadManagementService.ts";
import { inputAuthor, VerifiedInputAuthor } from "./messageProvenance.ts";
import { isVerifiedPersonSession } from "./personSession.ts";
import { guardOutsideDispatch } from "./sandbox/OutsideTurn.ts";
import { makeScratchLaunch } from "./scratchCreation.ts";

type DispatchArgs = Parameters<typeof Intake.dispatchCommand>;
type LaunchInput = Parameters<typeof Intake.launchThread>[0];

export const webSocketProvenance = <DA, DE, DR, LA, LE, LR>(
  session: Pick<AuthenticatedSession, "sessionId">,
  auth: Pick<EnvironmentAuth["Service"], "listClientSessions">,
  intake: {
    readonly dispatchCommand: (...args: DispatchArgs) => Effect.Effect<DA, DE, DR>;
    readonly launchThread: (input: LaunchInput) => Effect.Effect<LA, LE, LR>;
  },
) => {
  const actor = isVerifiedPersonSession(session, auth).pipe(Effect.map(inputAuthor));
  return {
    asCaller: <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      Effect.flatMap(actor, (createdBy) =>
        effect.pipe(Effect.provideService(VerifiedInputAuthor, createdBy)),
      ),
    dispatchCommand: (...[command, sender]: DispatchArgs) => {
      if (command.type === "runtime-request.respond" || command.type === "queued-run.edit")
        return Effect.flatMap(actor, (createdBy) =>
          intake
            .dispatchCommand(command, sender)
            .pipe(Effect.provideService(VerifiedInputAuthor, createdBy)),
        );
      if (!("creationSource" in command)) return intake.dispatchCommand(command, sender);
      return Effect.flatMap(actor, (createdBy) =>
        intake.dispatchCommand(
          withCreationProvenance(command, {
            createdBy,
            creationSource: command.creationSource ?? "web",
          }),
          sender,
        ),
      );
    },
    launchThread: (input: LaunchInput) =>
      Effect.flatMap(actor, (createdBy) => intake.launchThread({ ...input, createdBy })),
  };
};

export const wsIntake = Effect.fn("Banneret.webSocketThreadIntake")(function* (
  session: AuthenticatedSession,
  intake: Pick<typeof Intake, "dispatchCommand" | "launchThread">,
) {
  const auth = yield* EnvironmentAuth;
  const scratchLaunch = yield* makeScratchLaunch(session);
  const context =
    yield* Effect.context<Effect.Services<ReturnType<typeof isVerifiedPersonSession>>>();
  const person = isVerifiedPersonSession(session, auth).pipe(Effect.provideContext(context));
  const guardOutside =
    <Services>(command: DispatchArgs[0], services: Context.Context<Services>) =>
    <A, E, R>(
      dispatch: Effect.Effect<A, E, R>,
    ): Effect.Effect<A, E | EnvironmentAuthorizationError, Exclude<R, Services>> =>
      guardOutsideDispatch(command, person).pipe(
        Effect.andThen(dispatch),
        Effect.provideContext(services),
      );
  return { scratchLaunch, guardOutside, ...webSocketProvenance(session, auth, intake) };
});
