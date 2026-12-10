import { ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { EnvironmentAuth, type AuthenticatedSession } from "../auth/EnvironmentAuth.ts";
import * as Intake from "../orchestration-v2/ThreadMessageIntake.ts";
import { withCreationProvenance } from "../orchestration-v2/ThreadManagementService.ts";
import { inputAuthor, VerifiedInputAuthor } from "./messageProvenance.ts";
import { isVerifiedPersonSession } from "./personSession.ts";
import { makeScratchLaunch } from "./scratchCreation.ts";
import { makeThreadGroups } from "./threadGroupWorkspaces.ts";

import { personProviderAuth } from "./providerTurn.ts";
import type { ProviderAuthService } from "../provider/ProviderAuthService.ts";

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
      return Effect.flatMap(actor, (createdBy) =>
        intake
          .dispatchCommand(
            withCreationProvenance(command, {
              createdBy,
              creationSource: "creationSource" in command ? command.creationSource : "web",
            }),
            sender,
          )
          .pipe(Effect.provideService(VerifiedInputAuthor, createdBy)),
      );
    },
    launchThread: (input: LaunchInput) =>
      Effect.flatMap(actor, (createdBy) =>
        intake
          .launchThread({ ...input, createdBy })
          .pipe(Effect.provideService(VerifiedInputAuthor, createdBy)),
      ),
  };
};

export const wsIntake = Effect.fn("Banneret.webSocketThreadIntake")(function* (
  session: AuthenticatedSession,
) {
  const auth = yield* EnvironmentAuth;
  const scratchLaunch = yield* makeScratchLaunch(session);
  const groups = yield* makeThreadGroups;
  return {
    scratchLaunch,
    ...webSocketProvenance(session, auth, {
      dispatchCommand: (...[command, sender]: DispatchArgs) =>
        groups.guard(command, (allowed) => Intake.dispatchCommand(allowed, sender)),
      launchThread: (input: LaunchInput) => {
        if (input.group === undefined) return Intake.launchThread(input);
        const { group, ...ungrouped } = input;
        // A launch that names no thread yet has no thread to leave out of the group's members.
        const thread = {
          id: input.threadId ?? ThreadId.make("banneret:new-thread"),
          projectId: input.projectId,
        };
        return Effect.flatMap(groups.mayStart(thread, group.id), (fits) =>
          Intake.launchThread(fits ? input : ungrouped),
        );
      },
    }),
    auth: <E, R>(service: Effect.Effect<ProviderAuthService["Service"], E, R>) =>
      Effect.flatMap(service, (value) => personProviderAuth(session, value)),
  };
});
