// Banneret Hub: who may reach threads in every workspace here: a signed local CLI session, and a
// thread a person granted with `thread cross-workspace`. Grants are database rows, so no file an
// agent can place grants anything. A `--from` grant names a linked environment's thread; it is only
// audited for now (crossWorkspacePeers.ts).
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";

export interface PeerGrant {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  /** The title the thread last sent with a call here; null until it calls. */
  readonly title: string | null;
}

/** Each change is one statement, so a reported revoke is never undone by a concurrent grant. */
export const crossWorkspaceGrants = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const ready = Effect.andThen(
    sql`CREATE TABLE IF NOT EXISTS banneret_cross_workspace_grants (
      thread_id TEXT PRIMARY KEY NOT NULL
    )`,
    sql`CREATE TABLE IF NOT EXISTS banneret_cross_workspace_peer_grants (
      environment_id TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      title TEXT,
      PRIMARY KEY (environment_id, thread_id)
    )`,
  );
  return {
    ready,
    list: sql<{
      readonly thread_id: string;
    }>`SELECT thread_id FROM banneret_cross_workspace_grants ORDER BY thread_id`.pipe(
      Effect.map((rows) => rows.map((row) => ThreadId.make(row.thread_id))),
    ),
    listPeers: sql<{
      readonly environment_id: string;
      readonly thread_id: string;
      readonly title: string | null;
    }>`SELECT environment_id, thread_id, title FROM banneret_cross_workspace_peer_grants
       ORDER BY environment_id, thread_id`.pipe(
      Effect.map((rows) =>
        rows.map((row): PeerGrant => ({
          environmentId: EnvironmentId.make(row.environment_id),
          threadId: ThreadId.make(row.thread_id),
          title: row.title,
        })),
      ),
    ),
    has: (threadId: ThreadId) =>
      sql`SELECT 1 FROM banneret_cross_workspace_grants WHERE thread_id = ${threadId}`.pipe(
        Effect.map((rows) => rows.length > 0),
      ),
    hasPeer: (environmentId: EnvironmentId, threadId: ThreadId) =>
      sql`SELECT 1 FROM banneret_cross_workspace_peer_grants
          WHERE environment_id = ${environmentId} AND thread_id = ${threadId}`.pipe(
        Effect.map((rows) => rows.length > 0),
      ),
    grant: (threadId: ThreadId, from?: EnvironmentId) =>
      from === undefined
        ? sql`INSERT OR IGNORE INTO banneret_cross_workspace_grants (thread_id) VALUES (${threadId})`
        : sql`INSERT OR IGNORE INTO banneret_cross_workspace_peer_grants (environment_id, thread_id)
              VALUES (${from}, ${threadId})`,
    revoke: (threadId: ThreadId, from?: EnvironmentId) =>
      from === undefined
        ? sql`DELETE FROM banneret_cross_workspace_grants WHERE thread_id = ${threadId}`
        : sql`DELETE FROM banneret_cross_workspace_peer_grants
              WHERE environment_id = ${from} AND thread_id = ${threadId}`,
    /** Keeps the title a granted thread last called with, so Settings can name it. */
    notePeerTitle: (environmentId: EnvironmentId, threadId: ThreadId, title: string) =>
      sql`UPDATE banneret_cross_workspace_peer_grants SET title = ${title}
          WHERE environment_id = ${environmentId} AND thread_id = ${threadId}
            AND title IS NOT ${title}`,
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
