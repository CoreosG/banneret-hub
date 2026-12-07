import {
  CommandId,
  EnvironmentId,
  type ProviderInstanceId,
  type OrchestrationV2DomainEvent,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Sqlite from "../persistence/Sqlite.ts";
import { VerifiedInputAuthor } from "./messageProvenance.ts";
import { openWorkAuthority, stampWorkAuthority } from "./workAuthority.ts";

export const recordTestPersonAuthority = (threadId: ThreadId, runId: RunId) =>
  Effect.gen(function* () {
    const authority = yield* openWorkAuthority();
    const event = yield* stampWorkAuthority(
      {
        type: "message.dispatch",
        threadId,
        commandId: CommandId.make(`test:person:${runId}`),
      } as never,
      {
        type: "run.created",
        threadId,
        runId,
        payload: { id: runId },
      } as OrchestrationV2DomainEvent,
    );
    yield* authority.record([event]);
  }).pipe(Effect.provideService(VerifiedInputAuthor, "user"));

export const verifiedWorkDatabase = (threadId: ThreadId, runId: RunId) =>
  Layer.effectDiscard(recordTestPersonAuthority(threadId, runId)).pipe(
    Layer.provideMerge(Sqlite.layerMemory),
  );

import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import { ProviderInstanceRegistry } from "../provider/ProviderInstanceRegistry.ts";
import { registerSensitiveCards } from "./sensitiveCards.ts";

export const verifiedPromptApprovalDatabase = (
  threadId: ThreadId,
  runId: RunId,
  provider: ProviderInstanceId,
) => {
  const environment = EnvironmentId.make("provider-prompt-test");
  const auth = {
    isLogoutPrompt: (text: string, attachments: boolean) => text === "/logout" && !attachments,
  };
  return Layer.mergeAll(
    verifiedWorkDatabase(threadId, runId),
    Layer.succeed(ServerEnvironmentIdentity, { getEnvironmentId: Effect.succeed(environment) }),
    Layer.mock(ProviderInstanceRegistry)({
      getInstance: (id) => Effect.succeed(id === provider ? ({ auth } as never) : undefined),
    }),
    Layer.effectDiscard(registerSensitiveCards(environment, (card) => card.approve)),
  );
};
