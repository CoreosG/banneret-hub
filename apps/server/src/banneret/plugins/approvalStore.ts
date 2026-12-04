// @effect-diagnostics nodeBuiltinImport:off - hashing and SQLite writes are synchronous within one decision.
import * as NodeCrypto from "node:crypto";
import type * as NodeSqlite from "node:sqlite";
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
  /** A thread move's places when it was held; empty for every other call. */
  fromPlace?: string;
  toPlace?: string;
}
/** `dismiss` hides an expired call from its thread and Needs you; it decides nothing. */
export type Choice = "once" | "always" | "refuse" | "dismiss";
/**
 * What let a call run: a person's decision on its card, an always rule, or Workspace & relay on Allow.
 * Empty while nobody has let it run.
 */
export type Authorized = "" | "person" | "rule" | "allow";
/** How long a held call waits for a person before it expires. */
export const heldCallLifetimeMs = 86_400_000;
/** What the agent reads when nobody decided its call in time. */
export const expiredByAgeMessage = "This approval expired after 24 hours; ask again.";
/** What the agent reads when the person denies a call without giving a reason. */
export const deniedWithoutReason = "The person denied this call.";
const replaced = "A later call replaced this one.";
export interface Approval extends HeldCall {
  id: string;
  created: number;
  /** When a pending call expires, on this machine's clock. */
  expiresAt: number;
  state: "pending" | "running" | "scheduled" | "ran" | "failed" | "unknown" | "refused" | "expired";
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
    CREATE TABLE IF NOT EXISTS dismissed(id TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS rules(threadId TEXT,source TEXT,name TEXT,destination TEXT,actor TEXT, PRIMARY KEY(threadId,source,name,destination));
    CREATE TABLE IF NOT EXISTS turnEnd(threadId TEXT PRIMARY KEY, id TEXT NOT NULL, turn TEXT NOT NULL);
    UPDATE calls SET state='unknown' WHERE state='running';
    DELETE FROM turnEnd WHERE id NOT IN (SELECT id FROM calls WHERE state='scheduled');
    UPDATE calls SET state='expired' WHERE state='pending' AND context='null'`);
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
  // A call kept for its turn's end keeps its card after it runs, even when nobody clicked it.
  if (!columns.has("kept")) db.exec("ALTER TABLE calls ADD COLUMN kept INTEGER NOT NULL DEFAULT 0");
  for (const column of ["fromPlace", "toPlace"])
    if (!columns.has(column))
      db.exec(`ALTER TABLE calls ADD COLUMN ${column} TEXT NOT NULL DEFAULT ''`);
  const nextDecision = "(SELECT COALESCE(MAX(decided),0)+1 FROM calls)";
  const maskedCallKey = NodeCrypto.randomBytes(32);
  // Only an age expiry gets this reason, which keeps it apart from a turn that ended.
  function expireOld() {
    db.prepare(
      "UPDATE calls SET state='expired', reason=? WHERE state='pending' AND created<=unixepoch('subsec')*1000-?",
    ).run(expiredByAgeMessage, heldCallLifetimeMs);
  }
  function unpack(row: Record<string, unknown>) {
    return maskRow({
      ...row,
      sensitive: !!row.sensitive,
      allowAlways: !!row.allowAlways,
      expiresAt: Math.round(Number(row.created)) + heldCallLifetimeMs,
    } as unknown as Approval);
  }
  function getRow(id: string) {
    expireOld();
    const row = db.prepare("SELECT * FROM calls WHERE id=?").get(id);
    if (!row) throw new Error("Call approval not found.");
    return row;
  }
  const get = (id: string) => unpack(getRow(id));
  function transaction<T>(body: () => T) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = body();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  return {
    get,
    list(thread?: string) {
      expireOld();
      return (
        thread
          ? db
              .prepare(
                "SELECT * FROM calls WHERE threadId=? AND (actor!='' OR kept=1 OR state IN ('pending','expired')) AND id NOT IN (SELECT id FROM dismissed) ORDER BY created",
              )
              .all(thread)
          : db
              .prepare(
                "SELECT * FROM calls WHERE (state='pending' OR (state='expired' AND reason=? AND id NOT IN (SELECT id FROM dismissed))) ORDER BY created",
              )
              .all(expiredByAgeMessage)
      ).map(unpack);
    },
    /** Pending calls, oldest first, for the expiry timer. */
    pending() {
      return db
        .prepare("SELECT * FROM calls WHERE state='pending' ORDER BY created")
        .all()
        .map(unpack);
    },
    /** `allowed`: Workspace & relay is on Allow, so the call runs like one an always rule matches. */
    hold(input: HeldCall, exactArgs = input.args, allowed = false) {
      const call = maskRow(input);
      const { threadId, turn, source, name, args, context, allowAlways } = call;
      const digest =
        context === "null"
          ? NodeCrypto.createHmac("sha256", maskedCallKey)
          : NodeCrypto.createHash("sha256");
      const hash = digest.update(canonical(JSON.parse(exactArgs))).digest("hex");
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
        db
          .prepare("SELECT 1 FROM rules WHERE threadId=? AND source=? AND name=? AND destination=?")
          .get(threadId, source, name, call.destination);
      const id = NodeCrypto.randomUUID();
      const authorized: Authorized = rule ? "rule" : allowed ? "allow" : "";
      db.prepare(
        `INSERT INTO calls (id,threadId,threadTitle,destination,sensitive,turn,source,name,args,context,hash,allowAlways,created,state,authorized,decided,fromPlace,toPlace) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,unixepoch('subsec')*1000,?,?,${authorized ? nextDecision : "0"},?,?)`,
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
        authorized ? "running" : "pending",
        authorized,
        call.fromPlace ?? "",
        call.toPlace ?? "",
      );
      return get(id);
    },
    decide(id: string, choice: Choice, actor: string, reason: string) {
      if (choice === "dismiss") {
        const row = getRow(id);
        if (row.state !== "expired") throw new Error("Only an expired call can be dismissed.");
        db.prepare("INSERT OR IGNORE INTO dismissed VALUES(?)").run(id);
        return { call: get(id), won: true };
      }
      let won = false;
      db.exec("BEGIN IMMEDIATE");
      try {
        const row = getRow(id);
        if (row.state === "pending") {
          const call = unpack(row);
          won = true;
          if (choice === "always" && !call.allowAlways)
            throw new Error("This call needs approval each time.");
          const decision = maskRow({
            actor: actor.trim() || "Unknown client",
            reason: choice === "refuse" ? reason.trim() || deniedWithoutReason : "",
          });
          db.prepare(
            `UPDATE calls SET state=?, actor=?, reason=?, authorized='person', decided=${nextDecision} WHERE id=?`,
          ).run(choice === "refuse" ? "refused" : "running", decision.actor, decision.reason, id);
          if (choice === "always")
            db.prepare("INSERT OR REPLACE INTO rules VALUES(?,?,?,?,?)").run(
              call.threadId,
              call.source,
              call.name,
              call.destination,
              decision.actor,
            );
        } else if (row.state === "scheduled" && choice === "refuse") {
          won = true;
          const decision = maskRow({
            actor: actor.trim() || "Unknown client",
            reason: reason.trim() || "Cancelled before the turn ended.",
          });
          db.prepare("UPDATE calls SET state='refused', actor=?, reason=? WHERE id=?").run(
            decision.actor,
            decision.reason,
            id,
          );
          db.prepare("DELETE FROM turnEnd WHERE id=?").run(id);
        }
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
      return { call: get(id), won };
    },
    finish(id: string, state: "ran" | "failed", reason = "") {
      db.prepare("UPDATE calls SET state=?,reason=? WHERE id=? AND state='running'").run(
        state,
        maskRow({ reason }).reason,
        id,
      );
    },
    /**
     * The running call asks to finish when its turn ends: one per thread, so the one decided last wins,
     * whichever asks first. `note` is what its card says meanwhile. False when a call decided later is
     * already waiting: this one then fails.
     */
    runAtTurnEnd(id: string, note: string) {
      return transaction(() => {
        const row = getRow(id);
        if (row.state !== "running") throw new Error("This call is no longer running.");
        const threadId = row.threadId as string;
        const earlier = db
          .prepare(
            "SELECT turnEnd.id, calls.decided FROM turnEnd JOIN calls ON calls.id=turnEnd.id WHERE turnEnd.threadId=?",
          )
          .get(threadId);
        if (earlier && earlier.id !== id) {
          const superseded = (earlier.decided as number) > (row.decided as number);
          db.prepare(
            "UPDATE calls SET state='failed', reason=? WHERE id=? AND state IN ('running','scheduled')",
          ).run(replaced, superseded ? id : (earlier.id as string));
          if (superseded) return false;
        }
        db.prepare("INSERT OR REPLACE INTO turnEnd VALUES(?,?,?)").run(
          threadId,
          id,
          row.turn as string,
        );
        db.prepare("UPDATE calls SET state='scheduled', kept=1, reason=? WHERE id=?").run(
          maskRow({ note }).note,
          id,
        );
        return true;
      });
    },
    /** Calls waiting for their turn to end. */
    waitingForTurnEnd() {
      return db.prepare("SELECT threadId,id,turn FROM turnEnd").all() as Array<{
        threadId: string;
        id: string;
        turn: string;
      }>;
    },
    /** Takes a waiting call to run it; false when it already ran or was cancelled. */
    claimAtTurnEnd(id: string) {
      return transaction(() => {
        db.prepare("DELETE FROM turnEnd WHERE id=?").run(id);
        return (
          db
            .prepare("UPDATE calls SET state='running', reason='' WHERE id=? AND state='scheduled'")
            .run(id).changes > 0
        );
      });
    },
    expire(id: string) {
      db.prepare("UPDATE calls SET state='expired' WHERE id=? AND state='pending'").run(id);
    },
  };
}
