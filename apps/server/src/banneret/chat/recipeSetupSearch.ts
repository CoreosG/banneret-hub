// Banneret Hub: what search leaves out. A recipe setup chat is never a result. A persona chat, and
// the threads it delegates to, are results only for the verified person, as in the thread list;
// agents' tools and other sessions find nothing of them.
import { ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import { ThreadSearch, ThreadSearchError } from "../../orchestration-v2/ThreadSearch.ts";
import { RecipeSetupOwner } from "./recipeSetupPrivacy.ts";

export const layer = Layer.effect(
  ThreadSearch,
  Effect.gen(function* () {
    const search = yield* ThreadSearch;
    const sql = yield* SqlClient.SqlClient;
    /** The threads this caller must not find. */
    const hidden = Effect.gen(function* () {
      const person = yield* yield* RecipeSetupOwner;
      const personaThreads = person
        ? sql``
        : sql`OR thread_id GLOB 'persona-chat-*'
            OR json_extract(payload_json, '$.lineage.rootThreadId') GLOB 'persona-chat-*'`;
      const rows = yield* sql<{ readonly id: string }>`
        SELECT thread_id AS id FROM orchestration_v2_projection_threads
        WHERE thread_id GLOB 'recipe-setup-*' ${personaThreads}
      `;
      return new Set(rows.map(({ id }) => ThreadId.make(id)));
    }).pipe(Effect.mapError((cause) => new ThreadSearchError({ operation: "query", cause })));
    const without = <
      T extends { readonly matches: ReadonlyArray<{ readonly threadId: ThreadId }> },
    >(
      excluded: ReadonlySet<ThreadId>,
      result: T,
    ): T => ({
      ...result,
      matches: result.matches.filter((hit) => !excluded.has(hit.threadId)),
    });
    return ThreadSearch.of({
      search: Effect.fn("RecipeSetup.search")(function* (input) {
        const excludedThreadIds = yield* hidden;
        // A variable, not a literal: the service's declared input leaves `excludedThreadIds` out.
        const request = { ...input, excludedThreadIds };
        return without(excludedThreadIds, yield* search.search(request));
      }),
      searchThreads: Effect.fn("RecipeSetup.searchThreads")(function* (input) {
        return without(yield* hidden, yield* search.searchThreads(input));
      }),
      searchOlderSettled: Effect.fn("RecipeSetup.searchOlderSettled")(function* (input) {
        const excluded = yield* hidden;
        return (yield* search.searchOlderSettled(input)).filter((id) => !excluded.has(id));
      }),
    });
  }),
);
