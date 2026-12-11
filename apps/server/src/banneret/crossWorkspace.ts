import { resolveWorkspacePolicy, anyWorkspacePolicy } from "./workspacePolicy.ts";
// Banneret Hub: who may reach threads in every workspace here: a thread a person granted. `thread
// cross-workspace` only asks (personRequests.ts); a device signs in the app. The separate
// grant authority verifies each row before it can widen reach. A linked thread's grant names the link session a person here
// approved and the thread calling through it (crossWorkspacePeers.ts).
import { SignedCrossWorkspaceApproval, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import {
  GrantAuthority,
  type GrantRevocation,
  type GrantTarget,
  type SignedGrant,
} from "./grantAuthority.ts";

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

interface GrantRow {
  readonly thread_id: string;
  readonly link_id: string | null;
  readonly title: string | null;
  readonly signed: string | null;
}

const keyOf = (threadId: string, linkId: string | null) => JSON.stringify([linkId, threadId]);
const signedJson = Schema.fromJsonString(SignedCrossWorkspaceApproval);
const decodeSigned = Schema.decodeUnknownOption(signedJson);
// A signed approval already has its schema's shape, so encoding it cannot fail.
const encodeSigned = (signed: SignedGrant) =>
  Schema.encodeEffect(signedJson)(signed).pipe(Effect.orDie);

const signedGrantFor = (raw: string | null, threadId: string, linkId: string | null) => {
  const signed = Option.getOrUndefined(decodeSigned(raw));
  if (
    signed === undefined ||
    signed.approval.action === "revoke" ||
    signed.approval.threadId !== threadId ||
    signed.approval.linkId !== linkId
  )
    return undefined;
  return signed;
};

export const crossWorkspaceGrants = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const authority = yield* GrantAuthority;
  const ready = Effect.gen(function* () {
    yield* sql`CREATE TABLE IF NOT EXISTS banneret_cross_workspace_grants (
      thread_id TEXT PRIMARY KEY NOT NULL
    )`;
    yield* sql`CREATE TABLE IF NOT EXISTS banneret_cross_workspace_link_grants (
      link_id TEXT NOT NULL, thread_id TEXT NOT NULL, title TEXT,
      PRIMARY KEY (link_id, thread_id)
    )`;
    yield* sql`CREATE TABLE IF NOT EXISTS banneret_cross_workspace_labels (
      link_id TEXT NOT NULL, thread_id TEXT NOT NULL, title TEXT NOT NULL, host TEXT NOT NULL,
      PRIMARY KEY (link_id, thread_id)
    )`;
    yield* sql`CREATE TABLE IF NOT EXISTS banneret_cross_workspace_proofs (
      target TEXT PRIMARY KEY NOT NULL, signed TEXT NOT NULL
    )`;
    yield* sql`CREATE TABLE IF NOT EXISTS banneret_pending_grant_revocations (
      target TEXT PRIMARY KEY NOT NULL, id TEXT NOT NULL, signed TEXT NOT NULL
    )`;
  });
  const pendingFor = (key: string) =>
    sql<{ readonly id: string; readonly signed: string }>`SELECT id, signed
      FROM banneret_pending_grant_revocations WHERE target = ${key}`;
  const retryRevoke = Effect.fnUntraced(function* (
    { threadId, linkId }: GrantTarget,
    pending: Effect.Success<ReturnType<typeof pendingFor>>[number],
  ) {
    const target = { threadId, linkId };
    // An empty proof is a revoke made while the Hub held no signed grant.
    const grant = signedGrantFor(pending.signed, threadId, linkId);
    if (pending.signed !== "" && !grant) return undefined;
    const receipt = yield* authority.revoke({ id: pending.id, ...target, grant });
    if (receipt !== undefined) {
      yield* sql`DELETE FROM banneret_pending_grant_revocations
        WHERE target = ${keyOf(target.threadId, target.linkId)} AND id = ${pending.id}`;
    }
    return receipt;
  });
  // Retry with the original proof and authority before admitting a grant for this target.
  const fence = (target: GrantTarget) =>
    sql.withTransaction(
      Effect.gen(function* () {
        const [pending] = yield* pendingFor(keyOf(target.threadId, target.linkId));
        return pending === undefined || (yield* retryRevoke(target, pending)) !== undefined;
      }),
    );
  const check = (row: GrantRow) => {
    const signed = signedGrantFor(row.signed, row.thread_id, row.link_id);
    if (!signed) return Effect.succeed(false);
    return Effect.flatMap(fence(signed.approval), (fenced) =>
      fenced ? authority.verify(signed) : Effect.succeed(false),
    );
  };
  const rows = sql<GrantRow>`
    SELECT g.thread_id, NULL AS link_id, NULL AS title, p.signed
    FROM banneret_cross_workspace_grants g
    LEFT JOIN banneret_cross_workspace_proofs p ON p.target = json_array(NULL, g.thread_id)
    UNION ALL
    SELECT g.thread_id, g.link_id, g.title, p.signed
    FROM banneret_cross_workspace_link_grants g
    LEFT JOIN banneret_cross_workspace_proofs p ON p.target = json_array(g.link_id, g.thread_id)
    ORDER BY link_id, thread_id`;
  const classify = rows.pipe(
    Effect.flatMap((found) =>
      Effect.forEach(found, (row) => Effect.map(check(row), (valid) => ({ row, valid }))),
    ),
  );
  const linksOf = (classified: Effect.Success<typeof classify>): LinkGrant[] =>
    classified.flatMap(({ row, valid }) =>
      !valid || row.link_id === null
        ? []
        : [
            {
              linkId: row.link_id,
              threadId: ThreadId.make(row.thread_id),
              title: row.title,
            },
          ],
    );
  const localOf = (classified: Effect.Success<typeof classify>): ThreadId[] =>
    classified.flatMap(({ row, valid }) =>
      valid && row.link_id === null ? [ThreadId.make(row.thread_id)] : [],
    );
  const unconfirmedOf = (classified: Effect.Success<typeof classify>): GrantTarget[] =>
    classified.flatMap(({ row, valid }) =>
      valid
        ? []
        : [
            {
              threadId: ThreadId.make(row.thread_id),
              linkId: row.link_id,
            },
          ],
    );
  const storedGrant = (threadId: ThreadId, linkId: string | null) => {
    const key = keyOf(threadId, linkId);
    return linkId === null
      ? sql<GrantRow>`SELECT g.thread_id, NULL AS link_id, NULL AS title, p.signed
          FROM banneret_cross_workspace_grants g
          LEFT JOIN banneret_cross_workspace_proofs p ON p.target = ${key}
          WHERE g.thread_id = ${threadId}`
      : sql<GrantRow>`SELECT g.thread_id, g.link_id, g.title, p.signed
          FROM banneret_cross_workspace_link_grants g
          LEFT JOIN banneret_cross_workspace_proofs p ON p.target = ${key}
          WHERE g.thread_id = ${threadId} AND g.link_id = ${linkId}`;
  };
  const has = (threadId: ThreadId, linkId: string | null) =>
    storedGrant(threadId, linkId).pipe(
      Effect.flatMap(([row]) => (row === undefined ? Effect.succeed(false) : check(row))),
    );
  return {
    ready,
    inspect: classify.pipe(
      Effect.map((classified) => ({
        local: localOf(classified),
        links: linksOf(classified),
        unconfirmed: unconfirmedOf(classified),
      })),
    ),
    list: classify.pipe(Effect.map(localOf)),
    listLinks: classify.pipe(Effect.map(linksOf)),
    has: (threadId: ThreadId) => has(threadId, null),
    hasLink: (linkId: string, threadId: ThreadId) => has(threadId, linkId),
    /** Whether a row is stored, signed or not: removing one never depends on the grant authority. */
    storesLink: (linkId: string, threadId: ThreadId) =>
      storedGrant(threadId, linkId).pipe(Effect.map((found) => found.length > 0)),
    challenge: (target: GrantTarget, revocationId?: string) =>
      fence(target).pipe(
        Effect.flatMap((fenced) =>
          fenced ? authority.challenge(target, revocationId) : Effect.undefined,
        ),
      ),
    approve: (signed: SignedGrant) => authority.apply(signed),
    recorded: authority.recorded,
    grant: (threadId: ThreadId, linkId: string | undefined, signed: SignedGrant) =>
      sql.withTransaction(
        Effect.gen(function* () {
          const link = linkId ?? null;
          yield* sql`INSERT OR REPLACE INTO banneret_cross_workspace_proofs (target, signed)
          VALUES (${keyOf(threadId, link)}, ${yield* encodeSigned(signed)})`;
          yield* link === null
            ? sql`INSERT OR IGNORE INTO banneret_cross_workspace_grants (thread_id) VALUES (${threadId})`
            : sql`INSERT OR IGNORE INTO banneret_cross_workspace_link_grants (link_id, thread_id)
                VALUES (${link}, ${threadId})`;
        }),
      ),
    revoke: (revocation: GrantRevocation, linkEnded = false) =>
      sql.withTransaction(
        Effect.gen(function* () {
          const { id, threadId, linkId } = revocation;
          const key = keyOf(threadId, linkId);
          const [pending] = yield* pendingFor(key);
          const [row] = yield* storedGrant(threadId, linkId);
          const signed = row && signedGrantFor(row.signed, threadId, linkId);
          yield* sql`DELETE FROM banneret_cross_workspace_proofs WHERE target = ${key}`;
          yield* linkId === null
            ? sql`DELETE FROM banneret_cross_workspace_grants WHERE thread_id = ${threadId}`
            : sql`DELETE FROM banneret_cross_workspace_link_grants
                WHERE link_id = ${linkId} AND thread_id = ${threadId}`;
          if (pending) {
            const receipt = yield* retryRevoke(revocation, pending);
            return {
              id: pending.id,
              status: receipt === undefined ? "pending" : receipt.removed ? "revoked" : "absent",
              held: false,
            } as const;
          }
          // Only a revoke of a signed grant leaves a person something to acknowledge or restore.
          const held = signed !== undefined;
          // An ended link's unsigned row gives no access, and with no authority set up there is
          // nobody to tell: a pending revocation would only stay behind.
          if (linkEnded && !held && !authority.configured)
            return { id, status: "absent", held } as const;
          // The authority hears of every revoke, grant here or not: an approval it holds that this
          // database lost, or one signed and still on its way, must not apply afterwards.
          const receipt = yield* authority.revoke({ id, threadId, linkId, grant: signed });
          if (receipt === undefined) {
            yield* sql`INSERT INTO banneret_pending_grant_revocations (target, id, signed)
              VALUES (${key}, ${id}, ${signed ? yield* encodeSigned(signed) : ""})`;
            return { id, status: "pending", held } as const;
          }
          return { id, status: receipt.removed ? "revoked" : "absent", held } as const;
        }),
      ),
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
