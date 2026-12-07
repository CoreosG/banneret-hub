import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { layer as guestService } from "../../guest/GuestShareService.ts";
import {
  OrchestratorProjectionError,
  OrchestratorV2,
} from "../../orchestration-v2/Orchestrator.ts";
import { isRecipeSetupThread } from "./recipeSetupPrivacy.ts";

const privateGuestThreads = Layer.effect(
  OrchestratorV2,
  Effect.gen(function* () {
    const threads = yield* OrchestratorV2;
    return OrchestratorV2.of({
      ...threads,
      getThreadRecords: Effect.fn("RecipeSetup.guestThreadRecords")((id, fields, options) =>
        isRecipeSetupThread(id)
          ? Effect.fail(new OrchestratorProjectionError({ threadId: id }))
          : threads.getThreadRecords(id, fields, options),
      ),
    });
  }),
);

// Covers both guest cookies and invites before their handlers fetch messages.
export const layer = Layer.fresh(guestService).pipe(Layer.provide(privateGuestThreads));
