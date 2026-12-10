import { AgentSessionScanError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import type { AgentSessionRecentThread } from "../../project/AgentSessionScanner.ts";

// Native providers can persist a second copy of the conversation. Import must
// not recreate a private chat (recipe setup, personal persona) under an unrelated public thread ID.
export const makeRecipeSetupImportFilter = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return <E, R>(outcomes: Stream.Stream<AgentSessionRecentThread, E, R>) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const rows = yield* sql<{ readonly nativeId: string }>`
      SELECT json_extract(payload_json, '$.nativeThreadRef.nativeId') AS nativeId
      FROM orchestration_v2_projection_provider_threads
      WHERE (thread_id GLOB 'recipe-setup-*' OR thread_id GLOB 'persona-chat-*'
          OR thread_id IN (
            SELECT thread_id FROM orchestration_v2_projection_threads
            WHERE json_extract(payload_json, '$.lineage.rootThreadId') GLOB 'persona-chat-*'
          ))
        AND json_extract(payload_json, '$.nativeThreadRef.nativeId') IS NOT NULL
    `.pipe(
          Effect.mapError(
            (cause) => new AgentSessionScanError({ operation: "read-projects", cause }),
          ),
        );
        const privateSessions = new Set(rows.map(({ nativeId }) => nativeId));
        return outcomes.pipe(
          Stream.filter((outcome) => {
            if (!("source" in outcome)) return true;
            const { providerSessionId, filePath } = outcome.source;
            return !privateSessions.has(providerSessionId) && !privateSessions.has(filePath);
          }),
        );
      }),
    );
});
