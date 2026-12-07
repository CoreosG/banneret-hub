import { ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import { ThreadSearch, ThreadSearchError } from "../../orchestration-v2/ThreadSearch.ts";
import { isRecipeSetupThread } from "./recipeSetupPrivacy.ts";

export const layer = Layer.effect(
  ThreadSearch,
  Effect.gen(function* () {
    const search = yield* ThreadSearch;
    const sql = yield* SqlClient.SqlClient;
    const privateIds = sql<{ readonly id: string }>`
    SELECT thread_id AS id FROM orchestration_v2_projection_threads
    WHERE thread_id GLOB 'recipe-setup-*'
  `.pipe(Effect.mapError((cause) => new ThreadSearchError({ operation: "query", cause })));
    const excludeHits = <
      T extends { readonly matches: ReadonlyArray<{ readonly threadId: ThreadId }> },
    >(
      result: T,
    ): T => ({
      ...result,
      matches: result.matches.filter((hit) => !isRecipeSetupThread(hit.threadId)),
    });
    return ThreadSearch.of({
      search: Effect.fn("RecipeSetup.search")((input) =>
        privateIds.pipe(
          Effect.flatMap((rows) => {
            const request = {
              ...input,
              excludedThreadIds: new Set(rows.map(({ id }) => ThreadId.make(id))),
            };
            return search.search(request);
          }),
          Effect.map(excludeHits),
        ),
      ),
      searchThreads: Effect.fn("RecipeSetup.searchThreads")((input) =>
        search.searchThreads(input).pipe(Effect.map(excludeHits)),
      ),
      searchOlderSettled: Effect.fn("RecipeSetup.searchOlderSettled")((input) =>
        search
          .searchOlderSettled(input)
          .pipe(Effect.map((ids) => ids.filter((id) => !isRecipeSetupThread(id)))),
      ),
    });
  }),
);
