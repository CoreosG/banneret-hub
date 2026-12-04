// @effect-diagnostics nodeBuiltinImport:off - these statements share the local note transaction.
import type * as NodeSqlite from "node:sqlite";

/**
 * Relay copy bookkeeping beside the notes. No key or recovery phrase is stored here: the derived
 * key lives in the Hub's secret store and the phrase is never kept.
 * `digest` is the note content at the last agreed `revision`; "unresolved" marks a conflict under review.
 */
export const relayCopyTables = `
create table if not exists relay_copy_settings(singleton integer primary key check(singleton=1),origin text not null,salt text not null,state text not null,status text not null default '');
create table if not exists relay_copy_notes(key text primary key,id text not null unique,revision text,digest text not null default '');
create table if not exists relay_copy_conflicts(key text primary key);
create trigger if not exists clear_relay_copy_conflict after delete on repo_conflicts begin delete from relay_copy_conflicts where key=old.key; end;`;

export type RelayCopyRunState = "active" | "paused";
export interface RelayCopyRow {
  readonly key: string;
  readonly id: string;
  readonly revision: string | null;
  readonly digest: string;
}

export function relayCopyState(db: NodeSqlite.DatabaseSync) {
  const row = (r: Record<string, unknown>): RelayCopyRow => ({
    key: String(r.key),
    id: String(r.id),
    revision: typeof r.revision === "string" ? r.revision : null,
    digest: String(r.digest),
  });
  return {
    setting() {
      const r = db.prepare("select * from relay_copy_settings where singleton=1").get();
      return r
        ? {
            origin: String(r.origin),
            salt: String(r.salt),
            state: (r.state === "paused" ? "paused" : "active") as RelayCopyRunState,
            status: String(r.status),
          }
        : undefined;
    },
    /** A different destination or salt is a fresh copy: old baselines must not read as deletions. */
    enable(origin: string, salt: string) {
      const old = db.prepare("select origin,salt from relay_copy_settings where singleton=1").get();
      if (!old || old.origin !== origin || old.salt !== salt)
        db.exec("delete from relay_copy_notes");
      db.prepare("insert or replace into relay_copy_settings values(1,?,?,'active','')").run(
        origin,
        salt,
      );
    },
    setState(state: RelayCopyRunState) {
      db.prepare("update relay_copy_settings set state=? where singleton=1").run(state);
    },
    status(message: string) {
      db.prepare("update relay_copy_settings set status=? where singleton=1").run(message);
    },
    /** Forget the destination. Local notes and any open conflict reviews stay. */
    clear() {
      db.exec("delete from relay_copy_settings; delete from relay_copy_notes;");
    },
    rows() {
      return new Map(
        db
          .prepare("select * from relay_copy_notes")
          .all()
          .map((r) => [String(r.key), row(r)]),
      );
    },
    remember(key: string, id: string, revision: string | null, digest: string) {
      db.prepare("delete from relay_copy_notes where id=? and key<>?").run(id, key);
      db.prepare("insert or replace into relay_copy_notes values(?,?,?,?)").run(
        key,
        id,
        revision,
        digest,
      );
    },
    forget(key: string) {
      db.prepare("delete from relay_copy_notes where key=?").run(key);
    },
    conflict(key: string) {
      db.prepare("insert or replace into relay_copy_conflicts values(?)").run(key);
    },
  };
}
