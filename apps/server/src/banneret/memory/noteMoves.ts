// Banneret Hub: a note being moved or deleted is never half-applied; a durable record lets a restart
// finish or undo it. Change: begin (`retargets` row, source copy hidden) -> target written -> source removed.
// Delete with Undo: live -> trashed (`trashed_notes`, 5 s, hidden from every read) -> purged or live again.
// The states are tabled in docs/hub/map/memory.md.
import type * as NodeSqlite from "node:sqlite";

/** Every table that holds a part of one note, keyed by note key. */
const noteTables = [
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
  "funnel",
  "note_links",
  "send_anyway",
  "main_imports",
] as const;
type NoteTable = (typeof noteTables)[number];
export type NoteRows = Partial<Record<NoteTable, NodeSqlite.SQLInputValue[][]>>;

export const moveTables = `
  create table if not exists retargets(moveId text primary key, key text not null unique,
    toScope text not null, destination text not null, snapshot text not null);
  create table if not exists moved_in(moveId text primary key, key text not null);
  create table if not exists trashed_notes(undoId text primary key, key text not null, snapshot text not null, expiresAt integer not null);`;

/** Adds a column a store made before it existed lacks: nullable, empty, no data rewritten. */
export function addColumn(
  db: NodeSqlite.DatabaseSync,
  table: string,
  column: string,
  type: string,
) {
  if (
    !db
      .prepare(`pragma table_info(${table})`)
      .all()
      .some((row) => row.name === column)
  )
    db.exec(`alter table ${table} add column ${column} ${type}`);
}

/** How long a deleted note can be brought back. */
export const undoKeepMs = 5000;

export function takeNote(db: NodeSqlite.DatabaseSync, key: string): NoteRows {
  const rows: NoteRows = {};
  for (const table of noteTables)
    rows[table] = db
      .prepare(`select * from ${table} where key=?`)
      .all(key)
      .map((row) => Object.values(row) as NodeSqlite.SQLInputValue[]);
  return rows;
}

export function putNote(db: NodeSqlite.DatabaseSync, rows: NoteRows) {
  // The note first: the other tables follow it by key.
  for (const table of noteTables)
    for (const values of rows[table] ?? [])
      db.prepare(`insert or replace into ${table} values(${values.map(() => "?").join(",")})`).run(
        ...values,
      );
}
