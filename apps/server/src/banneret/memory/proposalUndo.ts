// oxlint-disable effecttsgo/node-builtin-import -- undo receipts share the local note transaction.
import * as NodeCrypto from "node:crypto";
import type * as NodeSqlite from "node:sqlite";

export const proposalUndoTables = `
  create table if not exists proposal_confirmation_undo(
    thread text, confirmationId text, key text, version text, lastUsedAt integer,
    useCount integer, expires integer, snapshot text, primary key(thread,confirmationId,key)
  );`;

const snapshotTables = [
  "notes",
  "note_scope",
  "note_path_delivery",
  "proposal_origins",
  "imports",
  "captured_proposals",
  "review",
  "uses",
  "repo_conflicts",
  "repo_conflict_scope",
] as const;
type Snapshot = Partial<Record<(typeof snapshotTables)[number], NodeSqlite.SQLInputValue[][]>>;

export function proposalUndo(db: NodeSqlite.DatabaseSync, thread: string, now: number) {
  const version = (key: NodeSqlite.SQLOutputValue) =>
    db.prepare("select version from review where key=?").get(key)?.version;
  return {
    expire() {
      db.prepare("delete from proposal_confirmation_undo where expires<=?").run(now);
    },
    snapshot(key: string, replaced: readonly string[]): Snapshot {
      const result: Snapshot = {};
      // Confirming can resolve a repository conflict or replace an earlier skill and its metadata.
      for (const table of snapshotTables) {
        const keys =
          table === "repo_conflicts" || table === "repo_conflict_scope"
            ? [key, ...replaced]
            : replaced;
        if (!keys.length) continue;
        const read = db.prepare(`select * from ${table} where key=?`);
        result[table] = keys.flatMap((id) => read.all(id).map((row) => Object.values(row)));
      }
      return result;
    },
    record(
      confirmation: { id: string; expiresAt: number },
      previous: Record<string, NodeSqlite.SQLOutputValue>,
      snapshot: Snapshot,
    ) {
      db.prepare("insert into proposal_confirmation_undo values(?,?,?,?,?,?,?,?)").run(
        thread,
        confirmation.id,
        previous.key!,
        version(previous.key!)!,
        previous.lastUsedAt!,
        previous.useCount!,
        confirmation.expiresAt,
        JSON.stringify(snapshot),
      );
    },
    restore(confirmationId: string) {
      const rows = db
        .prepare(
          "select * from proposal_confirmation_undo where thread=? and confirmationId=? and expires>? order by rowid desc",
        )
        .all(thread, confirmationId, now);
      if (!rows.length) throw new Error("The undo window ended.");
      // Reverse confirmation order so a superseded skill is restored before undoing its confirmation.
      for (const row of rows) {
        const note = db
          .prepare("select useCount, lastUsedAt, confirmedAt from notes where key=?")
          .get(row.key!);
        if (
          version(row.key!) !== row.version ||
          note?.useCount !== row.useCount ||
          !note ||
          note.lastUsedAt !== note.confirmedAt
        )
          throw new Error("The note changed.");
        db.prepare("update notes set confirmedAt=null,lastUsedAt=? where key=?").run(
          row.lastUsedAt!,
          row.key!,
        );
        db.prepare("update review set version=? where key=?").run(
          NodeCrypto.randomUUID(),
          row.key!,
        );
        const snapshot = JSON.parse(String(row.snapshot)) as Snapshot;
        for (const table of snapshotTables) {
          for (const values of snapshot[table] ?? []) {
            db.prepare(`insert into ${table} values(${values.map(() => "?").join(",")})`).run(
              ...values,
            );
          }
        }
      }
      db.prepare("delete from proposal_confirmation_undo where thread=? and confirmationId=?").run(
        thread,
        confirmationId,
      );
    },
  };
}
