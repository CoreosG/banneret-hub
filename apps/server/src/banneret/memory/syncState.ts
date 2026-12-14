import type * as NodeSqlite from "node:sqlite";

import type { Proposal } from "./store.ts";

export const syncTables = `
create table if not exists repo_settings(singleton integer primary key check(singleton=1),url text,projects integer,status text);
create table if not exists repo_base(url text, folder text, key text, local text, remote text, primary key(url,folder,key));
create table if not exists repo_conflicts(key text primary key,alternative text);
create table if not exists repo_conflict_scope(key text primary key,globs text,providers text,file text);
create trigger if not exists clear_repo_conflict_scope after delete on repo_conflicts begin delete from repo_conflict_scope where key=old.key; end;
create table if not exists repo_confirmed(url text primary key);
create table if not exists repo_pending(project text primary key,revision integer not null);
create table if not exists repo_encryption(singleton integer primary key check(singleton=1),salt text not null);
create trigger if not exists clear_repo_conflict after delete on notes begin delete from repo_conflicts where key=old.key; end;
create trigger if not exists resolve_repo_conflict after update of confirmedAt on notes when new.confirmedAt is not null begin delete from repo_conflicts where key=new.key; end;`;

export function syncState(db: NodeSqlite.DatabaseSync) {
  return {
    setting() {
      const row = db.prepare("select * from repo_settings where singleton=1").get();
      return {
        url: String(row?.url ?? ""),
        projects: Boolean(row?.projects),
        status: String(row?.status ?? ""),
      };
    },
    /**
     * A confirmation belongs to one address. Encryption stays required when the address changes and
     * ends only when the copy is turned off, so a new address never gets plaintext by accident.
     */
    configure(url: string, projects: boolean) {
      db.prepare("insert or replace into repo_settings values(1,?,?,'')").run(
        url,
        Number(projects),
      );
      db.prepare("delete from repo_confirmed where url<>?").run(url);
      if (!url) db.exec("delete from repo_encryption");
    },
    /** The person said this non-GitHub repository is private. */
    confirmPrivate(url: string) {
      db.prepare("insert or replace into repo_confirmed values(?)").run(url);
    },
    confirmedPrivate(url: string) {
      return Boolean(db.prepare("select 1 from repo_confirmed where url=?").get(url));
    },
    /** The salt of the key this store's copy must be encrypted with; undefined for a plaintext copy. */
    encryption() {
      const row = db.prepare("select salt from repo_encryption where singleton=1").get();
      return row ? String(row.salt) : undefined;
    },
    encrypt(salt: string) {
      db.prepare("insert or replace into repo_encryption values(1,?)").run(salt);
    },
    /** A change is waiting to be copied. Stored, so a restart or a crash does not forget it. */
    owe(project: string) {
      db.prepare(
        "insert into repo_pending values(?,1) on conflict(project) do update set revision=revision+1",
      ).run(project);
    },
    /** Which change is waiting to be copied; undefined when none is. */
    owed(project: string) {
      const row = db.prepare("select revision from repo_pending where project=?").get(project);
      return row ? Number(row.revision) : undefined;
    },
    /** Forgets it, unless something changed again after the copy that settles it began. */
    settle(project: string, revision: number) {
      db.prepare("delete from repo_pending where project=? and revision=?").run(project, revision);
    },
    status(url: string, message: string) {
      db.prepare("update repo_settings set status=? where singleton=1 and url=?").run(message, url);
    },
    baseline(url: string, folder: string) {
      return new Map(
        db
          .prepare("select * from repo_base where url=? and folder=?")
          .all(url, folder)
          .map((r) => [String(r.key), { local: String(r.local), remote: String(r.remote) }]),
      );
    },
    remember(url: string, folder: string, key: string, local: string, remote: string) {
      db.prepare("insert or replace into repo_base values(?,?,?,?,?)").run(
        url,
        folder,
        key,
        local,
        remote,
      );
    },
    restore(key: string, meta: Record<string, unknown>) {
      const integer = (v: unknown) =>
        typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null;
      db.prepare(
        "update notes set createdAt=coalesce(?,createdAt), confirmedAt=?,lastUsedAt=?,useCount=?,pinned=?,disputedAt=?,disputeReason=? where key=?",
      ).run(
        integer(meta.created),
        integer(meta.confirmedAt),
        integer(meta.lastUsedAt),
        integer(meta.useCount) ?? 0,
        Number(meta.pinned === 1),
        integer(meta.disputedAt),
        typeof meta.disputeReason === "string" ? meta.disputeReason : null,
        key,
      );
    },
    conflict(key: string, alternative: Proposal | null) {
      db.prepare("insert or replace into repo_conflicts values(?,?)").run(
        key,
        alternative?.text ?? null,
      );
      db.prepare("delete from repo_conflict_scope where key=?").run(key);
      if (alternative)
        db.prepare("insert into repo_conflict_scope values(?,?,?,?)").run(
          key,
          alternative.pathGlobs?.length ? JSON.stringify(alternative.pathGlobs) : null,
          alternative.providers?.length ? JSON.stringify(alternative.providers) : null,
          alternative.file ?? null,
        );
    },
    pending(key: string) {
      return Boolean(db.prepare("select 1 from repo_conflicts where key=?").get(key));
    },
  };
}
