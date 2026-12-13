// Banneret Hub: what a notes store keeps about moving notes about the person to Personal
// (docs/hub/map/memory.md#notes-about-you): whether the person chose to keep them, and which left, so
// Undo moves back only those. A move is the same durable record Change uses (noteMoves.ts).
// oxlint-disable effecttsgo/node-builtin-import -- names a move and digests a note's text.
import * as NodeCrypto from "node:crypto";
import type * as NodeSqlite from "node:sqlite";
import type { MemoryPersonalCandidate } from "@t3tools/contracts";
import { takeNote } from "./noteMoves.ts";

export const promoteTables = `
  create table if not exists promote_kept(id integer primary key check(id=1));
  create table if not exists promoted(key text primary key, projectId text, digest text not null);`;
const digest = (text: string) => NodeCrypto.createHash("sha256").update(text).digest("hex");

// Confirmed, undisputed notes of kind user or feedback. One that names a project file or path stays:
// Personal has no project to hold it.
const candidates = `from notes left join review using(key)
  where confirmedAt is not null and disputeReason is null and kind in ('user','feedback')
    and notes.key not in (select key from retargets)
    and notes.key not in (select key from note_scope where file is not null or globs is not null)`;

export function promoteState(db: NodeSqlite.DatabaseSync, shown: (text: string) => string) {
  const begin = (
    key: string,
    toScope: "project" | "workspace" | "personal",
    destination: string,
    hint: string | null,
  ) => {
    const rows = takeNote(db, key);
    const moveId = NodeCrypto.randomUUID();
    db.prepare(
      "insert into retargets(moveId,key,toScope,destination,snapshot) values(?,?,?,?,?)",
    ).run(moveId, key, toScope, destination, JSON.stringify({ rows, hint }));
    return { moveId, key, toScope, destination, rows, hint };
  };
  const projectOf = (value: NodeSqlite.SQLOutputValue) => (value === null ? null : String(value));
  return {
    /** Every project's notes in this store: the main orchestrator reviews them all. */
    candidates(): MemoryPersonalCandidate[] {
      return db
        .prepare(
          `select notes.key,text,kind,coalesce(version,'') as version ${candidates} order by createdAt,notes.key`,
        )
        .all()
        .map((row) => ({
          key: String(row.key),
          version: String(row.version),
          text: shown(String(row.text)),
          about: String(row.kind) as MemoryPersonalCandidate["about"],
        }));
    },
    /**
     * The card is answered once the person kept the notes, or while one that left is still gone. It is
     * read off the notes, so a restart in the middle of a move or an Undo needs nothing more.
     */
    answered: () =>
      !!db
        .prepare(
          "select 1 from promote_kept union all select 1 from promoted where key not in (select key from notes) limit 1",
        )
        .get(),
    keep() {
      db.prepare("insert or ignore into promote_kept values(1)").run();
    },
    /** Starts a candidate's move to Personal, at the version the person saw. */
    leave(key: string, version: string, destination: string) {
      const row = db
        .prepare(`select projectId,text ${candidates} and notes.key=? and coalesce(version,'')=?`)
        .get(key, version);
      if (!row) return undefined;
      const projectId = projectOf(row.projectId!);
      // A digest, not the words: after the move the company's store no longer holds them.
      db.prepare("insert or replace into promoted(key,projectId,digest) values(?,?,?)").run(
        key,
        projectId,
        digest(String(row.text)),
      );
      return begin(key, "personal", destination, projectId);
    },
    /** What this store let go under `key`, and the project it was in. */
    left(key: string) {
      const row = db.prepare("select projectId,digest from promoted where key=?").get(key);
      return row ? { projectId: projectOf(row.projectId!), digest: String(row.digest) } : undefined;
    },
    forget(key: string) {
      db.prepare("delete from promoted where key=?").run(key);
    },
    /**
     * In the Personal store: starts the way back, only while the note still reads as it did when it
     * left. Words the person has since written there never reach the company.
     */
    giveBack(key: string, left: { projectId: string | null; digest: string }, destination: string) {
      const row = db
        .prepare(
          "select text from notes where key=? and confirmedAt is not null and key not in (select key from retargets)",
        )
        .get(key);
      return row && digest(String(row.text)) === left.digest
        ? begin(key, left.projectId === null ? "workspace" : "project", destination, left.projectId)
        : undefined;
    },
  };
}
