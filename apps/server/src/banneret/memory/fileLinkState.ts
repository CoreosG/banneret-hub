// Banneret Hub: what a notes store keeps about provider files (docs/hub/map/memory.md#provider-files):
// the source an imported note links to, the providers a note is sent to anyway, and what a memory
// model found. It holds paths, line numbers and digests, never a file's text.
import type * as NodeSqlite from "node:sqlite";
import type { FileDriver } from "./providerFiles.ts";

export const fileLinkTables = `
  create table if not exists note_links(key text primary key, driver text not null, path text not null,
    label text not null, line integer not null, hash text not null, topic integer not null);
  create table if not exists send_anyway(key text not null, driver text not null, primary key(key,driver));
  create table if not exists file_matches(key text not null, digest text not null, wording text not null,
    line integer not null, primary key(key,digest,wording));
  create trigger if not exists delete_file_links after delete on notes begin
    delete from note_links where key=old.key; delete from send_anyway where key=old.key;
    delete from file_matches where key=old.key; end;`;

/** Where an imported note came from: the rule on `line` of a file, as it read then (`hash`). */
export interface NoteLink {
  readonly driver: FileDriver;
  readonly path: string;
  readonly label: string;
  readonly line: number;
  readonly hash: string;
  readonly topic: boolean;
}

const linkRow = (row: Record<string, NodeSqlite.SQLOutputValue>) => ({
  key: String(row.key),
  driver: String(row.driver) as FileDriver,
  path: String(row.path),
  label: String(row.label),
  line: Number(row.line),
  hash: String(row.hash),
  topic: !!row.topic,
});

export function fileLinkState(db: NodeSqlite.DatabaseSync) {
  return {
    link(key: string, link: NoteLink) {
      db.prepare("insert or replace into note_links values(?,?,?,?,?,?,?)").run(
        key,
        link.driver,
        link.path,
        link.label,
        link.line,
        link.hash,
        Number(link.topic),
      );
    },
    links() {
      return db.prepare("select * from note_links order by label,line").all().map(linkRow);
    },
    linkOf(key: string) {
      const row = db.prepare("select * from note_links where key=?").get(key);
      return row && linkRow(row);
    },
    unlink(key: string) {
      db.prepare("delete from note_links where key=?").run(key);
    },
    sendAnyway(key: string) {
      return db
        .prepare("select driver from send_anyway where key=?")
        .all(key)
        .map((row) => String(row.driver));
    },
    setSendAnyway(key: string, driver: FileDriver, on: boolean) {
      db.prepare(
        on
          ? "insert or ignore into send_anyway values(?,?)"
          : "delete from send_anyway where key=? and driver=?",
      ).run(key, driver);
    },
    /** The line a model found the note on in this version of a file, 0 for none, undefined if unasked. */
    matched(key: string, digest: string, wording: string) {
      const row = db
        .prepare("select line from file_matches where key=? and digest=? and wording=?")
        .get(key, digest, wording);
      return row === undefined ? undefined : Number(row.line);
    },
    saveMatch(key: string, digest: string, wording: string, line: number) {
      // An older wording of the note is never asked about again.
      db.prepare("delete from file_matches where key=? and wording<>?").run(key, wording);
      db.prepare("insert or replace into file_matches values(?,?,?,?)").run(
        key,
        digest,
        wording,
        line,
      );
    },
  };
}
