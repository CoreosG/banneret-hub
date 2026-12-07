import { AgentSessionScanError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import type { AgentSessionRecentThread } from "../../project/AgentSessionScanner.ts";

type NativeThread = {
  readonly instanceId: string;
  readonly nativeId: string;
};

const nativeKey = (instance: string, id: string) => JSON.stringify([instance, id]);

// Native providers can persist a second copy of the conversation. Import must
// not recreate a private setup chat under an unrelated public thread ID.
export const makeRecipeSetupImportFilter = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return <E, R>(outcomes: Stream.Stream<AgentSessionRecentThread, E, R>) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const rows = yield* sql<NativeThread>`
      SELECT provider_instance_id AS instanceId,
             json_extract(payload_json, '$.nativeThreadRef.nativeId') AS nativeId
      FROM orchestration_v2_projection_provider_threads
      WHERE thread_id GLOB 'recipe-setup-*'
        AND provider_instance_id IS NOT NULL
        AND json_extract(payload_json, '$.nativeThreadRef.nativeId') IS NOT NULL
    `.pipe(
          Effect.mapError(
            (cause) => new AgentSessionScanError({ operation: "read-projects", cause }),
          ),
        );
        const privateSessions = new Set(
          rows.map(({ instanceId, nativeId }) => nativeKey(instanceId, nativeId)),
        );
        return outcomes.pipe(
          Stream.filter((outcome) => {
            if (!("source" in outcome)) return true;
            const { providerInstanceId, providerSessionId, filePath } = outcome.source;
            return (
              !privateSessions.has(nativeKey(providerInstanceId, providerSessionId)) &&
              !privateSessions.has(nativeKey(providerInstanceId, filePath))
            );
          }),
        );
      }),
    );
});
