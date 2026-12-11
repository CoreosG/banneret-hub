import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { layer as guestService } from "../../guest/GuestShareService.ts";
import {
  OrchestratorProjectionError,
  OrchestratorV2,
} from "../../orchestration-v2/Orchestrator.ts";
import { isPrivateThread, makePersonaDelegates } from "./recipeSetupPrivacy.ts";

const privateGuestThreads = Layer.effect(
  OrchestratorV2,
  Effect.gen(function* () {
    const threads = yield* OrchestratorV2;
    const delegatesOf = yield* makePersonaDelegates;
    return OrchestratorV2.of({
      ...threads,
      getThreadRecords: Effect.fn("RecipeSetup.guestThreadRecords")((id, fields, options) =>
        delegatesOf([id]).pipe(
          Effect.filterOrFail(
            (delegates) => !isPrivateThread(id) && !delegates.has(id),
            () => new OrchestratorProjectionError({ threadId: id }),
          ),
          Effect.andThen(threads.getThreadRecords(id, fields, options)),
        ),
      ),
    });
  }),
);

// Covers both guest cookies and invites before their handlers fetch messages.
export const layer = Layer.fresh(guestService).pipe(Layer.provide(privateGuestThreads));
