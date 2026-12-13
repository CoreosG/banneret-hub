// Banneret Hub: what the CLI may ask of a person. A grant request applies nothing until a confirmed device
// signs its exact target. A revocation takes effect when asked and stays listed until a person signs an
// acknowledgement or restores access with a new signed grant. Neither a changed row nor a replay can grant.
//
//   grant:  pending --confirm, signed, before expiry--> confirmed
//           pending --decline-------------------------> declined
//           pending --withdraw, receipt or person------> withdrawn
//           pending --24 hours pass--------------------> expired   (a row past `expires_at` reads as expired)
//   revoke: pending --confirm or restore, signed-------> confirmed
//           pending --a newer revoke of the target-----> withdrawn
//   confirmed, declined, withdrawn and expired are final. A `confirmed` row is reported as such only when
//   the grant authority holds the receipt of that answer; a row it never recorded goes back to pending.
//   A pending request is deleted once its link is revoked, or a week after it expired (`pruneEndedLinks`).
// oxlint-disable effecttsgo/node-builtin-import -- a random request id.
import * as NodeCrypto from "node:crypto";

import { type GrantSignature, ThreadId } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import type * as Statement from "effect/sql/Statement";

import { crossWorkspaceGrants } from "./crossWorkspace.ts";
import { removeDeletedRequestReceipt } from "./withdrawalReceiptFile.ts";

const PERSON_REQUEST_TTL = Duration.hours(24);
/** A host clock that jumps ahead expires links early, so an expired link's rows outlast it by this. */
const EXPIRED_LINK_RETENTION = Duration.days(7);
const REVOKE_ACKNOWLEDGEMENT_DEADLINE = 253402300799000; // End of year 9999, display stays pending.

export type PersonRequestAction = "grant" | "revoke";
export type PersonRequestState = "pending" | "confirmed" | "declined" | "withdrawn" | "expired";

export interface PersonRequest {
  readonly id: string;
  readonly action: PersonRequestAction;
  /** The thread the grant is for. */
  readonly threadId: ThreadId;
  /** The link session it calls through, for a thread on another machine. */
  readonly linkId: string | null;
  readonly state: PersonRequestState;
  readonly appRevoke: boolean;
  readonly createdAt: number;
  readonly expiresAt: number;
}

interface Row {
  readonly id: string;
  readonly action: string;
  readonly thread_id: string;
  readonly link_id: string | null;
  readonly state: string;
  readonly created_at: number;
  readonly expires_at: number;
  readonly app_revoke?: number;
}

const isAction = (value: string): value is PersonRequestAction =>
  value === "grant" || value === "revoke";

/** What a row says now: a pending row past its time is expired, whatever the table holds. */
const stateOf = (row: Row, now: number): PersonRequestState =>
  row.state === "pending"
    ? row.expires_at <= now
      ? "expired"
      : "pending"
    : row.state === "confirmed" || row.state === "declined" || row.state === "withdrawn"
      ? row.state
      : "expired";

const requestOf = (row: Row, now: number): PersonRequest | undefined =>
  isAction(row.action)
    ? {
        id: row.id,
        action: row.action,
        threadId: ThreadId.make(row.thread_id),
        linkId: row.link_id,
        state: stateOf(row, now),
        appRevoke: row.app_revoke === 1,
        createdAt: row.created_at,
        expiresAt: row.expires_at,
      }
    : undefined;

export type Decision = "confirm" | "decline" | "restore";

/** What the person was shown when they answered. */
export interface Shown {
  readonly action: PersonRequestAction;
  readonly threadId: ThreadId;
  readonly linkId: string | null;
}

export interface Decided {
  readonly state: PersonRequestState;
  /** True only when this call changed a grant. */
  readonly applied: boolean;
  /** Why a confirmation was held back: the request stays pending. */
  readonly refusal?: string;
}

const receiptHash = (secret: string) =>
  NodeCrypto.createHash("sha256").update(secret).digest("hex");

export const personRequests = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const grants = yield* crossWorkspaceGrants;
  const ready = Effect.gen(function* () {
    yield* grants.ready;
    yield* sql`CREATE TABLE IF NOT EXISTS banneret_person_requests (
      id TEXT PRIMARY KEY NOT NULL,
      action TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      link_id TEXT,
      state TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      decided_at INTEGER
    )`;
    // One open request for one change, so a repeated command does not stack rows.
    yield* sql`CREATE UNIQUE INDEX IF NOT EXISTS banneret_person_requests_open
      ON banneret_person_requests (action, thread_id, ifnull(link_id, ''))
      WHERE state = 'pending'`;
    yield* sql`CREATE TABLE IF NOT EXISTS banneret_person_request_app_revokes (
      request_id TEXT PRIMARY KEY NOT NULL REFERENCES banneret_person_requests (id)
    )`;
    yield* sql`CREATE TABLE IF NOT EXISTS banneret_person_request_receipts (
      request_id TEXT PRIMARY KEY NOT NULL REFERENCES banneret_person_requests (id),
      digest TEXT NOT NULL
    )`;
  });

  const find = (id: string) =>
    sql<Row>`SELECT * FROM banneret_person_requests WHERE id = ${id}`.pipe(
      Effect.map((rows) => rows[0]),
    );

  const askFromCli = Effect.fn("PersonRequests.ask")(function* (
    action: PersonRequestAction,
    threadId: ThreadId,
    linkId?: string,
    source: "app" | "cli" = "cli",
  ) {
    const now = yield* Clock.currentTimeMillis;
    const expiresAt =
      action === "revoke"
        ? REVOKE_ACKNOWLEDGEMENT_DEADLINE
        : now + Duration.toMillis(PERSON_REQUEST_TTL);
    const id = NodeCrypto.randomUUID();
    const secret = NodeCrypto.randomBytes(32).toString("base64url");
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        // A request past its time no longer holds the place of a new one.
        yield* sql`UPDATE banneret_person_requests SET state = 'expired', decided_at = ${now}
          WHERE state = 'pending' AND expires_at <= ${now}`;
        const revoked =
          action === "revoke"
            ? yield* grants.revoke({ id, threadId, linkId: linkId ?? null })
            : undefined;
        if (revoked !== undefined) {
          if (revoked.status === "absent" || !revoked.held)
            return { id: revoked.id, receipt: null, revocation: revoked.status };
          yield* sql`UPDATE banneret_person_requests SET state = 'withdrawn', decided_at = ${now}
            WHERE state = 'pending' AND action = 'revoke' AND thread_id = ${threadId}
              AND link_id IS ${linkId ?? null}`;
        }
        const inserted = yield* sql<{
          readonly id: string;
        }>`INSERT OR IGNORE INTO banneret_person_requests
          (id, action, thread_id, link_id, state, created_at, expires_at)
          VALUES (${id}, ${action}, ${threadId}, ${linkId ?? null}, 'pending', ${now}, ${expiresAt}) RETURNING id`;
        if (revoked !== undefined) {
          if (source === "app")
            yield* sql`INSERT INTO banneret_person_request_app_revokes VALUES (${id})`;
          return { id, receipt: null, revocation: revoked.status };
        }
        if (inserted.length > 0) {
          yield* sql`INSERT INTO banneret_person_request_receipts (request_id, digest)
            VALUES (${id}, ${receiptHash(secret)})`;
          return { id, receipt: `${id}.${secret}` };
        }
        const open = yield* sql<Row>`SELECT * FROM banneret_person_requests
          WHERE state = 'pending' AND action = ${action} AND thread_id = ${threadId}
            AND ifnull(link_id, '') = ${linkId ?? ""}`;
        // A duplicate invocation never gets the creating invocation's receipt.
        return { id: open[0]!.id, receipt: null };
      }),
    );
  });

  const withdraw = Effect.fn("PersonRequests.withdraw")(function* (
    action: PersonRequestAction,
    handle: string,
    verifiedPerson: boolean,
  ) {
    if (action === "revoke") return false;
    const [id, secret, ...extra] = handle.split(".");
    if (!id || extra.length > 0 || (!verifiedPerson && !secret)) return false;
    const now = yield* Clock.currentTimeMillis;
    const moved = yield* sql<{ readonly id: string }>`UPDATE banneret_person_requests
      SET state = 'withdrawn', decided_at = ${now}
      WHERE id = ${id} AND action = ${action} AND state = 'pending' AND expires_at > ${now}
        AND (${verifiedPerson ? 1 : 0} = 1 OR EXISTS (
          SELECT 1 FROM banneret_person_request_receipts
          WHERE request_id = ${id} AND digest = ${receiptHash(secret ?? "")}
        ))
      RETURNING id`;
    return moved.length > 0;
  });

  const pending = Effect.fn("PersonRequests.pending")(function* () {
    const now = yield* Clock.currentTimeMillis;
    const rows = yield* sql<Row>`SELECT r.*, a.request_id IS NOT NULL AS app_revoke
      FROM banneret_person_requests r LEFT JOIN banneret_person_request_app_revokes a
        ON a.request_id = r.id WHERE state = 'pending' AND expires_at > ${now} ORDER BY r.created_at, r.rowid`;
    return rows.flatMap((row) => requestOf(row, now) ?? []);
  });

  const state = Effect.fn("PersonRequests.state")(function* (id: string) {
    const now = yield* Clock.currentTimeMillis;
    const row = yield* find(id);
    return row === undefined ? undefined : stateOf(row, now);
  });

  const decide = Effect.fn("PersonRequests.decide")(function* (
    id: string,
    decision: Decision,
    shown: Shown,
    check: (request: PersonRequest) => Effect.Effect<string | undefined>,
    proof?: GrantSignature,
  ) {
    const now = yield* Clock.currentTimeMillis;
    const decided: Decided | undefined = yield* sql.withTransaction(
      Effect.gen(function* () {
        const row = yield* find(id);
        const request = row === undefined ? undefined : requestOf(row, now);
        if (row === undefined || request === undefined) return undefined;
        const refused = (refusal: string) =>
          ({ state: "pending", applied: false, refusal }) satisfies Decided;
        if (request.state !== "pending" && request.state !== "confirmed") {
          if (row.state === "pending")
            yield* sql`UPDATE banneret_person_requests SET state = 'expired', decided_at = ${now}
              WHERE id = ${id} AND state = 'pending'`;
          return { state: request.state, applied: false } satisfies Decided;
        }
        // The answer is to what the person saw: a request that is not exactly that is not answered.
        if (
          shown.action !== request.action ||
          shown.threadId !== request.threadId ||
          shown.linkId !== request.linkId
        )
          return refused("That request is not the one you were shown. Reload and look again.");
        // A repeated answer. The row says it was confirmed, but anything that writes this database can
        // say that, so the grant authority's receipt decides.
        if (request.state === "confirmed") {
          const recorded = yield* grants.recorded(request);
          if (recorded === true) return { state: "confirmed", applied: false } satisfies Decided;
          if (recorded === undefined)
            return refused("Could not check this answer with the grant authority. Try again.");
          yield* sql`UPDATE OR IGNORE banneret_person_requests
            SET state = 'pending', decided_at = NULL WHERE id = ${id} AND state = 'confirmed'`;
          return refused(
            "The grant authority never recorded that answer. Reload and answer again.",
          );
        }
        const restore = decision === "restore";
        if (
          (restore && request.action !== "revoke") ||
          (decision === "decline" && request.action === "revoke")
        )
          return refused("Confirm the revocation or restore access.");
        if (decision === "decline") {
          const at = yield* Clock.currentTimeMillis;
          const [declined] = yield* sql<{ readonly id: string }>`UPDATE banneret_person_requests
            SET state = 'declined', decided_at = ${at}
            WHERE id = ${id} AND state = 'pending' AND expires_at > ${at} RETURNING id`;
          return { state: declined ? "declined" : "expired", applied: false } satisfies Decided;
        }
        const action = restore ? "grant" : request.action;
        const refusal = yield* check({ ...request, action });
        if (refusal !== undefined) return refused(refusal);
        const challenge = yield* grants.challenge(request, restore ? request.id : undefined);
        if (!challenge || !proof)
          return refused(
            "A confirmed device approval key is required. Access stays off until a grant is signed.",
          );
        if (restore && !challenge.canRestore)
          return refused("This revocation cannot restore access. Request a grant to give access.");
        const signed = {
          approval: {
            authority: challenge.authority,
            revision: challenge.revision,
            action: restore ? ("restore" as const) : request.action,
            id: request.id,
            threadId: request.threadId,
            linkId: request.linkId,
            expiresAt: request.expiresAt,
          },
          proof,
        };
        const at = yield* Clock.currentTimeMillis;
        if (request.expiresAt <= at) return { state: "expired", applied: false } satisfies Decided;
        if (!(yield* grants.approve(signed)))
          return refused(
            "Could not verify the device signature. Check that the device key is enrolled, then reload.",
          );
        if (action === "grant")
          yield* grants.grant(request.threadId, request.linkId ?? undefined, signed);
        yield* sql`UPDATE banneret_person_requests SET state = 'confirmed', decided_at = ${yield* Clock.currentTimeMillis}
          WHERE id = ${id} AND state = 'pending'`;
        return { state: "confirmed", applied: true } satisfies Decided;
      }),
    );
    return decided;
  });

  /** Sessions not revoked, and not expired for `longerThan`. */
  const sessionIds = (longerThan: Duration.Duration) =>
    Effect.map(
      DateTime.now,
      (now) => sql`SELECT session_id FROM auth_sessions WHERE revoked_at IS NULL
        AND expires_at > ${DateTime.formatIso(DateTime.subtractDuration(now, longerThan))}`,
    );

  // Only a live link gives access.
  const liveLinkIds = Effect.gen(function* () {
    const rows = yield* sql<{ readonly session_id: string }>`${yield* sessionIds(Duration.zero)}`;
    return new Set(rows.map((row) => row.session_id));
  });

  /** `lapsed` gives no access, like `ended`, but its rows are not deleted yet. */
  const linkState = Effect.fn("PersonRequests.linkState")(function* (linkId: string) {
    if ((yield* liveLinkIds).has(linkId)) return "live";
    const kept = yield* sessionIds(EXPIRED_LINK_RETENTION);
    return (yield* sql`SELECT 1 WHERE ${linkId} IN (${kept})`).length > 0 ? "lapsed" : "ended";
  });

  /** Revokes the link grants and deletes the pending requests whose `link_id` matches. */
  const deleteLinkRows = Effect.fnUntraced(function* (
    matches: Statement.Fragment,
    stateDir: string,
  ) {
    const requests = sql`state = 'pending' AND link_id IS NOT NULL AND ${matches}`;
    // Revoked at the grant authority too, so the same rows written back grant nothing. A revocation it
    // has yet to record stays, so it is still retried. One transaction each: a slow authority never
    // holds the database for all of them.
    const granted = yield* sql<{
      readonly link_id: string;
      readonly thread_id: string;
    }>`SELECT link_id, thread_id FROM banneret_cross_workspace_link_grants WHERE ${matches}`;
    yield* Effect.forEach(
      granted,
      ({ link_id, thread_id }) =>
        grants.revoke(
          { id: NodeCrypto.randomUUID(), threadId: ThreadId.make(thread_id), linkId: link_id },
          true,
        ),
      { discard: true },
    );
    const deleted = yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* sql`DELETE FROM banneret_person_request_receipts
          WHERE request_id IN (SELECT id FROM banneret_person_requests WHERE ${requests})`;
        yield* sql`DELETE FROM banneret_person_request_app_revokes
          WHERE request_id IN (SELECT id FROM banneret_person_requests WHERE ${requests})`;
        const rows = yield* sql<{
          readonly id: string;
        }>`DELETE FROM banneret_person_requests WHERE ${requests} RETURNING id`;
        return rows;
      }),
    );
    yield* Effect.forEach(deleted, ({ id }) => removeDeletedRequestReceipt(stateDir, id), {
      discard: true,
    });
  });

  const deleteLink = (linkId: string, stateDir: string) =>
    deleteLinkRows(sql`link_id = ${linkId}`, stateDir);

  const pruneEndedLinks = Effect.fn("PersonRequests.pruneEndedLinks")(function* (stateDir: string) {
    const kept = yield* sessionIds(EXPIRED_LINK_RETENTION);
    yield* deleteLinkRows(sql`link_id NOT IN (${kept})`, stateDir);
  });

  // `pending` lists what waits for a person, oldest first. `decide` is a person's answer: `check` runs on a confirmation, from what the server knows now, and
  // returns why the request cannot be applied, which leaves it pending. A request that is not pending
  // is answered with the state it is in.
  return {
    ready,
    askFromCli,
    pending,
    state,
    decide,
    withdraw,
    liveLinkIds,
    linkState,
    deleteLink,
    pruneEndedLinks,
  };
});
