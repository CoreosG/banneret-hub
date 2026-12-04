// Banneret Hub: who may reach threads in every workspace on this machine. Only two callers do: a
// `thread` CLI session, whose signed session token says it was issued to the local CLI, and a
// thread a person granted with `thread cross-workspace`. Grants are rows in the server's database,
// so no file an agent can place grants anything. The CLI commands are in crossWorkspaceCli.ts.
import { ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";

/** Each change is one statement, so a reported revoke is never undone by a concurrent grant. */
export const crossWorkspaceGrants = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const ready = sql`CREATE TABLE IF NOT EXISTS banneret_cross_workspace_grants (
    thread_id TEXT PRIMARY KEY NOT NULL
  )`;
  return {
    ready,
    list: sql<{
      readonly thread_id: string;
    }>`SELECT thread_id FROM banneret_cross_workspace_grants ORDER BY thread_id`.pipe(
      Effect.map((rows) => rows.map((row) => ThreadId.make(row.thread_id))),
    ),
    has: (threadId: ThreadId) =>
      sql`SELECT 1 FROM banneret_cross_workspace_grants WHERE thread_id = ${threadId}`.pipe(
        Effect.map((rows) => rows.length > 0),
      ),
    grant: (threadId: ThreadId) =>
      sql`INSERT OR IGNORE INTO banneret_cross_workspace_grants (thread_id) VALUES (${threadId})`,
    revoke: (threadId: ThreadId) =>
      sql`DELETE FROM banneret_cross_workspace_grants WHERE thread_id = ${threadId}`,
  };
});

/**
 * The one test for reaching every workspace on this machine. Peer links never pass: their thread
 * is not a local caller thread, and a linked client is never the local CLI. A failed read grants
 * nothing.
 */
export const makeCrossWorkspaceScope = Effect.gen(function* () {
  const grants = yield* crossWorkspaceGrants;
  yield* grants.ready.pipe(
    Effect.catch((cause) => Effect.logWarning("Could not prepare cross-workspace grants.", cause)),
  );
  return (caller: McpInvocationScope) => {
    if (caller.thread !== undefined) {
      return grants
        .has(caller.thread.threadId)
        .pipe(
          Effect.catch((cause) =>
            Effect.logWarning("Could not read cross-workspace grants; granting none.", cause).pipe(
              Effect.as(false),
            ),
          ),
        );
    }
    const client = caller.client;
    return Effect.succeed(
      client?.localCli === true && client.linked !== true && client.access === "full-access",
    );
  };
});
