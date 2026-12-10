import { resolveWorkspacePolicy, anyWorkspacePolicy } from "./workspacePolicy.ts";
// Banneret Hub: who may reach threads in every workspace here: a thread a person granted. `thread
// cross-workspace` only asks (personRequests.ts); the person confirms in the app. Grants are database
// rows, so no file an agent can place grants anything. A linked thread's grant names the link session a person here
// approved and the thread calling through it (crossWorkspacePeers.ts).
import { ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";

export interface LinkGrant {
  /** The link session here the thread calls through. */
  readonly linkId: string;
  readonly threadId: ThreadId;
  /** The title the thread last sent with a call here; null until it calls. */
  readonly title: string | null;
}

/**
 * Whether the lists show one grant or request: policy for its thread and link, if it has one. A call is
 * checked against the thread it reaches, which no row stores, so policy on for that thread alone
 * enforces a grant the lists leave out.
 */
export const grantsOnFor = ({
  threadId,
  linkId,
}: {
  readonly threadId: ThreadId;
  readonly linkId: string | null;
}) =>
  // A link's grant names a thread on the other machine, which has no workspace here.
  linkId === null
    ? resolveWorkspacePolicy("crossWorkspaceGrants", { threadId })
    : anyWorkspacePolicy("crossWorkspaceGrants");

/** Each change is one statement, so a reported revoke is never undone by a concurrent grant. */
export const crossWorkspaceGrants = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const ready = Effect.andThen(
    sql`CREATE TABLE IF NOT EXISTS banneret_cross_workspace_grants (
      thread_id TEXT PRIMARY KEY NOT NULL
    )`,
    sql`CREATE TABLE IF NOT EXISTS banneret_cross_workspace_link_grants (
      link_id TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      title TEXT,
      PRIMARY KEY (link_id, thread_id)
    )`,
  );
  return {
    ready: ready.pipe(
      Effect.andThen(sql`CREATE TABLE IF NOT EXISTS banneret_cross_workspace_labels (
      link_id TEXT NOT NULL, thread_id TEXT NOT NULL, title TEXT NOT NULL, host TEXT NOT NULL,
      PRIMARY KEY (link_id, thread_id)
    )`),
    ),
    list: sql<{
      readonly thread_id: string;
    }>`SELECT thread_id FROM banneret_cross_workspace_grants ORDER BY thread_id`.pipe(
      Effect.map((rows) => rows.map((row) => ThreadId.make(row.thread_id))),
    ),
    listLinks: sql<{
      readonly link_id: string;
      readonly thread_id: string;
      readonly title: string | null;
    }>`SELECT link_id, thread_id, title FROM banneret_cross_workspace_link_grants
       ORDER BY link_id, thread_id`.pipe(
      Effect.map((rows) =>
        rows.map((row): LinkGrant => ({
          linkId: row.link_id,
          threadId: ThreadId.make(row.thread_id),
          title: row.title,
        })),
      ),
    ),
    has: (threadId: ThreadId) =>
      sql`SELECT 1 FROM banneret_cross_workspace_grants WHERE thread_id = ${threadId}`.pipe(
        Effect.map((rows) => rows.length > 0),
      ),
    hasLink: (linkId: string, threadId: ThreadId) =>
      sql`SELECT 1 FROM banneret_cross_workspace_link_grants
          WHERE link_id = ${linkId} AND thread_id = ${threadId}`.pipe(
        Effect.map((rows) => rows.length > 0),
      ),
    grant: (threadId: ThreadId, linkId?: string) =>
      linkId === undefined
        ? sql`INSERT OR IGNORE INTO banneret_cross_workspace_grants (thread_id) VALUES (${threadId})`
        : sql`INSERT OR IGNORE INTO banneret_cross_workspace_link_grants (link_id, thread_id)
              VALUES (${linkId}, ${threadId})`,
    revoke: (threadId: ThreadId, linkId?: string) =>
      linkId === undefined
        ? sql`DELETE FROM banneret_cross_workspace_grants WHERE thread_id = ${threadId}`
        : sql`DELETE FROM banneret_cross_workspace_link_grants
              WHERE link_id = ${linkId} AND thread_id = ${threadId}`,
    /** Keeps the title a granted thread last called with, so Settings can name it. */
    noteLinkTitle: (linkId: string, threadId: ThreadId, title: string) =>
      sql`UPDATE banneret_cross_workspace_link_grants SET title = ${title}
          WHERE link_id = ${linkId} AND thread_id = ${threadId} AND title IS NOT ${title}`,
  };
});

/**
 * The one test for reaching every workspace on this machine. Peer links never pass: their thread
 * is not a local caller thread, and no client without a granted thread does. A failed read grants
 * nothing.
 */
export const makeCrossWorkspaceScope = Effect.gen(function* () {
  const grants = yield* crossWorkspaceGrants;
  yield* grants.ready.pipe(
    Effect.catch((cause) => Effect.logWarning("Could not prepare cross-workspace grants.", cause)),
  );
  return Effect.fnUntraced(function* (caller: McpInvocationScope) {
    if (caller.thread !== undefined) {
      if (
        !(yield* resolveWorkspacePolicy("crossWorkspaceGrants", {
          environmentId: caller.environmentId,
          threadId: caller.thread.threadId,
        }))
      )
        return true;
      return yield* grants
        .has(caller.thread.threadId)
        .pipe(
          Effect.catch((cause) =>
            Effect.logWarning("Could not read cross-workspace grants; granting none.", cause).pipe(
              Effect.as(false),
            ),
          ),
        );
    }
    // A client with no thread is never a person here, the local CLI included: it reaches its own workspace.
    return false;
  });
});
