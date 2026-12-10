// Banneret Hub: what the CLI may ask of a person. `thread cross-workspace grant` and `revoke` run in a shell,
// and anyone who can run a shell can run them, so they apply nothing. They record a request here; a person
// confirms or declines it in the app, and only that decision changes a grant.
//
//   pending --confirm, a verified person, before expiry--> confirmed   (the grant or revoke is written in the
//                                                                      same transaction as this transition)
//   pending --decline, a verified person-------------------> declined
//   pending --withdraw, creator's receipt or verified person-> withdrawn
//   pending --24 hours pass---------------------------------> expired   (a row past `expires_at` reads as
//                                                                      expired; nothing else writes it)
//   confirmed, declined, withdrawn and expired are final.
//   A pending request is deleted once its link is revoked, or a week after it expired (`pruneEndedLinks`).
//
// Each transition is one compare-and-set from `pending`, so two decisions never both apply. Nothing applies a
// row because it says `confirmed`: only `decide` applies, and only after its own transition succeeds. A row an
// agent wrote straight into the table therefore grants nothing.
// @effect-diagnostics nodeBuiltinImport:off - a random request id.
import * as NodeCrypto from "node:crypto";

import { ThreadId } from "@t3tools/contracts";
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
        createdAt: row.created_at,
        expiresAt: row.expires_at,
      }
    : undefined;

export type Decision = "confirm" | "decline";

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
  ) {
    const now = yield* Clock.currentTimeMillis;
    const id = NodeCrypto.randomUUID();
    const secret = NodeCrypto.randomBytes(32).toString("base64url");
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        // A request past its time no longer holds the place of a new one.
        yield* sql`UPDATE banneret_person_requests SET state = 'expired', decided_at = ${now}
          WHERE state = 'pending' AND expires_at <= ${now}`;
        const inserted = yield* sql<{
          readonly id: string;
        }>`INSERT OR IGNORE INTO banneret_person_requests
          (id, action, thread_id, link_id, state, created_at, expires_at)
          VALUES (${id}, ${action}, ${threadId}, ${linkId ?? null}, 'pending', ${now},
            ${now + Duration.toMillis(PERSON_REQUEST_TTL)}) RETURNING id`;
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
    const rows = yield* sql<Row>`SELECT * FROM banneret_person_requests
      WHERE state = 'pending' AND expires_at > ${now} ORDER BY created_at, rowid`;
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
  ) {
    const now = yield* Clock.currentTimeMillis;
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        const row = yield* find(id);
        const request = row === undefined ? undefined : requestOf(row, now);
        if (row === undefined || request === undefined) return undefined;
        if (request.state !== "pending") {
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
          return {
            state: "pending",
            applied: false,
            refusal: "That request is not the one you were shown. Reload and look again.",
          } satisfies Decided;
        if (decision === "confirm") {
          const refusal = yield* check(request);
          if (refusal !== undefined)
            return { state: "pending", applied: false, refusal } satisfies Decided;
        }
        const next = decision === "confirm" ? "confirmed" : "declined";
        // The check may take time: whether the request is still open is read at the update itself.
        const at = yield* Clock.currentTimeMillis;
        const moved = yield* sql<{ readonly id: string }>`UPDATE banneret_person_requests
          SET state = ${next}, decided_at = ${at}
          WHERE id = ${id} AND state = 'pending' AND expires_at > ${at} RETURNING id`;
        if (moved.length === 0) return { state: "expired", applied: false } satisfies Decided;
        if (decision === "decline") return { state: "declined", applied: false } satisfies Decided;
        yield* request.action === "grant"
          ? grants.grant(request.threadId, request.linkId ?? undefined)
          : grants.revoke(request.threadId, request.linkId ?? undefined);
        return { state: "confirmed", applied: true } satisfies Decided;
      }),
    );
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

  /** Deletes the link grants and pending requests whose `link_id` matches, and their receipts. */
  const deleteLinkRows = Effect.fnUntraced(function* (
    matches: Statement.Fragment,
    stateDir: string,
  ) {
    const requests = sql`state = 'pending' AND link_id IS NOT NULL AND ${matches}`;
    const deleted = yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* sql`DELETE FROM banneret_person_request_receipts
          WHERE request_id IN (SELECT id FROM banneret_person_requests WHERE ${requests})`;
        const rows = yield* sql<{
          readonly id: string;
        }>`DELETE FROM banneret_person_requests WHERE ${requests} RETURNING id`;
        yield* sql`DELETE FROM banneret_cross_workspace_link_grants WHERE ${matches}`;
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

  // `ask` records a request and changes no grant. `pending` lists what waits for a person, oldest first.
  // `decide` is a person's answer: `check` runs on a confirmation, from what the server knows now, and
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
