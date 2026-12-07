import {
  onlySetupOwnerSnapshot,
  publicThread,
  RecipeSetupOwner,
} from "./chat/recipeSetupPrivacy.ts";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { readScratchOwners } from "./ScratchOwnership.ts";

/** Include ownership in the same response as a shell so separate streams cannot expose it early. */
export const layer = Layer.effect(
  ThreadManagementService,
  Effect.gen(function* () {
    const threads = yield* ThreadManagementService;
    const owners = yield* Effect.context<Effect.Services<typeof readScratchOwners>>();
    // Unknown ownership sends no hint: null would read as Personal.
    const read = readScratchOwners.pipe(
      Effect.provideContext(owners),
      Effect.orElseSucceed(() => undefined),
    );
    type ShellSnapshot = Effect.Success<ReturnType<typeof threads.getShellSnapshot>>;
    const annotateSnapshot = (snapshot: ShellSnapshot) =>
      read.pipe(
        Effect.map((owners) => ({
          ...snapshot,
          threads: snapshot.threads.map((thread) => annotate(thread, owners)),
          archivedThreads: snapshot.archivedThreads.map((thread) => annotate(thread, owners)),
        })),
      );
    const annotate = (
      thread: OrchestrationV2ThreadShell,
      owners: Effect.Success<typeof readScratchOwners> | undefined,
    ) => (owners ? { ...thread, scratchWorkspaceId: owners[thread.id] ?? null } : thread);
    return ThreadManagementService.of({
      ...threads,
      listActiveShellIndex: Effect.fn("ScratchShellViews.listActiveShellIndex")(() =>
        threads
          .listActiveShellIndex()
          .pipe(
            Effect.flatMap((rows) =>
              Effect.flatMap(RecipeSetupOwner, (owner) =>
                Effect.map(owner, (verified) => (verified ? rows : rows.filter(publicThread))),
              ),
            ),
          ),
      ),
      getThreadShell: Effect.fn("ScratchShellViews.getThreadShell")((id) =>
        threads
          .getThreadShell(id)
          .pipe(
            Effect.flatMap((thread) =>
              thread === null
                ? Effect.succeed(null)
                : read.pipe(Effect.map((owners) => annotate(thread, owners))),
            ),
          ),
      ),
      getShellSnapshot: Effect.fn("ScratchShellViews.getShellSnapshot")((options) =>
        threads.getShellSnapshot(options).pipe(Effect.flatMap(annotateSnapshot)),
      ),
      readShellSnapshot: Effect.fn("ScratchShellViews.readShellSnapshot")((options) =>
        threads
          .readShellSnapshot(options)
          .pipe(
            Effect.map((snapshot) =>
              snapshot.pipe(
                Effect.flatMap(onlySetupOwnerSnapshot),
                Effect.flatMap(annotateSnapshot),
              ),
            ),
          ),
      ),
    });
  }),
);
