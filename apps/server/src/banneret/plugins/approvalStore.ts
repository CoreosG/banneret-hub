// @effect-diagnostics nodeBuiltinImport:off - hashing and SQLite writes are synchronous within one decision.
import * as NodeCrypto from "node:crypto";
import type * as NodeSqlite from "node:sqlite";
import * as Schema from "effect/Schema";
import { sensitiveAction } from "../sensitiveActions.ts";
import { approvalWaitLimitMs, approvalWaitTimeoutMessage } from "../sensitiveCards.ts";
import {
  REDACTED,
  REDACTED_JSON,
  redactSecretJson,
  redactSecretText,
} from "../safety/localSecretPolicy.ts";
import { builtInSecrets, type SecretScanner } from "../safety/secretScan.ts";

export interface HeldCall {
  threadId: string;
  threadTitle: string;
  destination: string;
  sensitive: boolean;
  turn: string;
  source: string;
  name: string;
  args: string;
  context: string;
  allowAlways: boolean;
  freshApproval?: boolean;
}
/** `dismiss` removes an expired call from its thread; it decides nothing. */
export type Choice = "once" | "always" | "refuse" | "dismiss";
/**
 * What let a call run: a person's decision on its card, an always rule, or its row set to Auto.
 * Empty while nobody has let it run.
 */
export type Authorized = "" | "person" | "rule" | "auto";
/** What the agent reads when the person denies a call without giving a reason. */
export const deniedWithoutReason = "The person denied this call.";
/** Calls one thread may have waiting for a person at once; a newer one is refused until a decision frees a place. */
export const HELD_CALLS_PER_THREAD = 20;
export class HeldCallCapReached extends Schema.TaggedError<HeldCallCapReached>()(
  "HeldCallCapReached",
  {},
) {
  override get message() {
    return `This thread already has ${HELD_CALLS_PER_THREAD} calls waiting for a person to decide. Stop asking and wait for a decision.`;
  }
}
export const isHeldCallCapReached = Schema.is(HeldCallCapReached);
export interface Approval extends HeldCall {
  id: string;
  created: number;
  state: "pending" | "running" | "ran" | "failed" | "unknown" | "refused" | "expired";
  actor: string;
  reason: string;
  authorized: Authorized;
  /** The order calls were let run in: a later decision has a larger number. */
  decided: number;
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (typeof value !== "object" || value === null) return JSON.stringify(value);
  return (
    "{" +
    Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => JSON.stringify(k) + ":" + canonical(v))
      .join(",") +
    "}"
  );
}

// Open once per machine process. Pending rows retain the transport context needed to run;
// an interrupted running row has no safe retry, whether the remote write returned or not.
export function approvalStore(
  db: NodeSqlite.DatabaseSync,
  scanners: () => readonly SecretScanner[] | undefined = () => [builtInSecrets],
  now: () => number = Date.now,
) {
  function maskRow<T extends object>(row: T): T {
    const policy = scanners();
    const safe = Object.fromEntries(
      Object.entries(row).map(([field, value]) => {
        if (typeof value !== "string" || field === "args" || field === "context") {
          return [field, value];
        }
        // The store generates these control values. Keep them addressable during a policy outage.
        const effective =
          field === "id" || field === "hash" || field === "state" || field === "authorized"
            ? (policy ?? [builtInSecrets])
            : policy;
        return [field, redactSecretText(value, effective) ?? REDACTED];
      }),
    );
    if (typeof safe.args === "string" && typeof safe.context === "string") {
      const args = redactSecretJson(safe.args, policy) ?? REDACTED_JSON;
      const withheld =
        args !== safe.args || redactSecretJson(safe.context, policy) !== safe.context;
      safe.args = args;
      if (withheld) safe.context = "null";
      if (
        withheld ||
        ["threadId", "source", "name", "destination"].some(
          (field) => safe[field] !== row[field as keyof T],
        )
      ) {
        safe.allowAlways = false;
      }
    }
    return safe as T;
  }

  db.exec(`CREATE TABLE IF NOT EXISTS calls (
    id TEXT PRIMARY KEY, threadId TEXT NOT NULL, turn TEXT NOT NULL, source TEXT NOT NULL,
    threadTitle TEXT NOT NULL,destination TEXT NOT NULL,sensitive INTEGER NOT NULL, name TEXT NOT NULL, args TEXT NOT NULL, context TEXT NOT NULL, hash TEXT NOT NULL,
    allowAlways INTEGER NOT NULL, created INTEGER NOT NULL, state TEXT NOT NULL,
    actor TEXT NOT NULL DEFAULT '', reason TEXT NOT NULL DEFAULT '');
    CREATE INDEX IF NOT EXISTS repeats ON calls(threadId,source,name,hash,state);
    CREATE INDEX IF NOT EXISTS pending_deadline ON calls(created) WHERE state='pending';
    CREATE TABLE IF NOT EXISTS rules(threadId TEXT,source TEXT,name TEXT,destination TEXT,actor TEXT, PRIMARY KEY(threadId,source,name,destination));
    UPDATE calls SET state='unknown' WHERE state='running';
    UPDATE calls SET state='failed' WHERE state='scheduled';
    UPDATE calls SET state='expired' WHERE state='pending' AND (context='null' OR source IN ('banneret-local', 'banneret-background'));
    UPDATE calls SET state='expired'
      WHERE state='pending' AND source='banneret' AND name='banneret_orchestrator'
        AND CASE WHEN json_valid(args) THEN json_extract(args, '$.action') END='set' `);
  const columns = new Set(
    db
      .prepare("PRAGMA table_info(calls)")
      .all()
      .map((column) => column.name),
  );
  if (!columns.has("authorized"))
    db.exec("ALTER TABLE calls ADD COLUMN authorized TEXT NOT NULL DEFAULT ''");
  if (!columns.has("decided"))
    db.exec("ALTER TABLE calls ADD COLUMN decided INTEGER NOT NULL DEFAULT 0");
  const nextDecision = "(SELECT COALESCE(MAX(decided),0)+1 FROM calls)";
  const maskedCallKey = NodeCrypto.randomBytes(32);
  function unpack(row: Record<string, unknown>) {
    return maskRow({
      ...row,
      sensitive: !!row.sensitive,
      allowAlways: !!row.allowAlways,
    } as unknown as Approval);
  }
  function getRow(id: string) {
    const row = db.prepare("SELECT * FROM calls WHERE id=?").get(id);
    if (!row) throw new Error("Call approval not found.");
    return row;
  }
  const get = (id: string) => unpack(getRow(id));
  const expire = (id: string, reason = "") =>
    db
      .prepare("UPDATE calls SET state='expired',reason=? WHERE id=? AND state='pending'")
      .run(reason, id).changes > 0;
  return {
    get,
    expire,
    release: (id: string) =>
      db
        .prepare("UPDATE calls SET state='running' WHERE id=? AND state='pending' AND created>?")
        .run(id, now() - approvalWaitLimitMs).changes > 0,
    oldestPendingCreated() {
      const created = db
        .prepare("SELECT created FROM calls WHERE state='pending' ORDER BY created LIMIT 1")
        .get()?.created;
      return typeof created === "number" ? created : undefined;
    },
    pendingThrough(cutoff: number) {
      return db
        .prepare("SELECT id FROM calls WHERE state='pending' AND created<=?")
        .all(cutoff)
        .map((row) => String(row.id));
    },
    sensitiveCardShown(key: string) {
      return !!db
        .prepare(
          "SELECT 1 FROM calls WHERE source='banneret-local' AND destination=? AND state != 'expired' LIMIT 1",
        )
        .get(key);
    },
    list(thread?: string) {
      return (
        thread
          ? db
              .prepare(
                "SELECT * FROM calls WHERE threadId=? AND (actor!='' OR state IN ('pending','expired')) ORDER BY created",
              )
              .all(thread)
          : db.prepare("SELECT * FROM calls WHERE state='pending' ORDER BY created").all()
      ).map(unpack);
    },
    /**
     * `allowed`: the call's row is on Auto, so it runs like one an always rule matches.
     * `ruleEligible`: an always rule may run it; false in a turn someone else started, or when the
     * company locks the row or its policy is unreadable.
     */
    hold(input: HeldCall, exactArgs = input.args, allowed = false, ruleEligible = false) {
      const parsed = JSON.parse(exactArgs) as unknown;
      const fresh =
        input.freshApproval === true || sensitiveAction({ name: input.name, args: parsed });
      const call = maskRow({ ...input, allowAlways: !fresh && input.allowAlways });
      const { threadId, turn, source, name, args, context, allowAlways } = call;
      const digest =
        context === "null"
          ? NodeCrypto.createHmac("sha256", maskedCallKey)
          : NodeCrypto.createHash("sha256");
      const hash = digest.update(canonical(parsed)).digest("hex");
      // A Deny covers one call: only the same turn asking again gets the same denial without a card.
      const refused = db
        .prepare(
          "SELECT * FROM calls WHERE threadId=? AND turn=? AND source=? AND name=? AND hash=? AND destination=? AND state='refused' LIMIT 1",
        )
        .get(threadId, turn, source, name, hash, call.destination);
      if (refused) return unpack(refused);
      // A call an always rule runs has no actor: nobody decided it, so it gets no approval card.
      const rule =
        allowAlways &&
        ruleEligible &&
        db
          .prepare("SELECT 1 FROM rules WHERE threadId=? AND source=? AND name=? AND destination=?")
          .get(threadId, source, name, call.destination);
      const authorized: Authorized = rule ? "rule" : allowed && !fresh ? "auto" : "";
      // A call that waits for a person is bounded per thread; one a rule or Auto row runs is not held at all.
      if (
        !authorized &&
        Number(
          db
            .prepare("SELECT COUNT(*) AS n FROM calls WHERE threadId=? AND state='pending'")
            .get(threadId)?.n,
        ) >= HELD_CALLS_PER_THREAD
      )
        throw new HeldCallCapReached();
      const id = NodeCrypto.randomUUID();
      db.prepare(
        `INSERT INTO calls (id,threadId,threadTitle,destination,sensitive,turn,source,name,args,context,hash,allowAlways,created,state,authorized,decided) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,${authorized ? nextDecision : "0"})`,
      ).run(
        id,
        threadId,
        call.threadTitle,
        call.destination,
        Number(call.sensitive),
        turn,
        source,
        name,
        args,
        context,
        hash,
        Number(allowAlways),
        now(),
        authorized ? "running" : "pending",
        authorized,
      );
      return get(id);
    },
    decide(id: string, choice: Choice, actor: string, reason: string) {
      if (choice === "dismiss") {
        const row = getRow(id);
        if (row.state !== "expired") throw new Error("Only an expired call can be dismissed.");
        // A dismissed call is deleted: nothing keeps it.
        const call = get(id);
        db.prepare("DELETE FROM calls WHERE id=?").run(id);
        return { call, won: true, timedOut: false };
      }
      let won = false;
      let timedOut = false;
      db.exec("BEGIN IMMEDIATE");
      try {
        const row = getRow(id);
        if (row.state === "pending") {
          const call = unpack(row);
          if (choice === "always" && !call.allowAlways)
            throw new Error("This call needs approval each time.");
          const decision = maskRow({
            actor: actor.trim() || "Unknown client",
            reason: choice === "refuse" ? reason.trim() || deniedWithoutReason : "",
          });
          won =
            db
              .prepare(
                `UPDATE calls SET state=?, actor=?, reason=?, authorized='person', decided=${nextDecision}
                 WHERE id=? AND created>?`,
              )
              .run(
                choice === "refuse" ? "refused" : "running",
                decision.actor,
                decision.reason,
                id,
                now() - approvalWaitLimitMs,
              ).changes > 0;
          if (!won) timedOut = expire(id, approvalWaitTimeoutMessage);
          if (won && choice === "always")
            db.prepare("INSERT OR REPLACE INTO rules VALUES(?,?,?,?,?)").run(
              call.threadId,
              call.source,
              call.name,
              call.destination,
              decision.actor,
            );
        }
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
      return { call: get(id), won, timedOut };
    },
    finish(id: string, state: "ran" | "failed", reason = "") {
      db.prepare("UPDATE calls SET state=?,reason=? WHERE id=? AND state='running'").run(
        state,
        maskRow({ reason }).reason,
        id,
      );
    },
    /** Every thread that still has a row. */
    threads() {
      return db
        .prepare("SELECT DISTINCT threadId FROM calls")
        .all()
        .map((row) => String(row.threadId));
    },
    /** Deletes every call and rule of a thread that is archived or deleted. */
    deleteThread(threadId: string) {
      db.prepare("DELETE FROM calls WHERE threadId=?").run(threadId);
      db.prepare("DELETE FROM rules WHERE threadId=?").run(threadId);
    },
  };
}
