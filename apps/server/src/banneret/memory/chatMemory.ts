// Banneret Hub: per-chat memory (docs/hub/map/memory.md#chat-memory). One short summary of a chat's
// working state, in a machine-local file apart from the notes stores, so no memory copy ever reads it.
// @effect-diagnostics nodeBuiltinImport:off - the local file uses Node's synchronous SQLite API.
import * as NodeSqlite from "node:sqlite";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

/** About 2 KB: a summary, never a transcript. */
export const chatMemoryLimit = 2048;
/** Material turns between two summaries. */
export const chatMemoryCadence = 3;
export const chatMemoryFileName = "chats.sqlite";
export const chatMemoryHeader =
  "Banneret Hub: a summary of this chat's working state, written by the Hub from this chat's own turns. It informs; the person's latest message wins.";

export interface ChatMemoryRow {
  readonly thread: string;
  readonly text: string;
  readonly provider: string | null;
  readonly updatedAt: number | null;
  readonly turnOrdinal: number;
  /** Material turns since the last summary. */
  readonly pendingTurns: number;
  readonly deliveredEpoch: number | null;
  readonly deliveredText: string | null;
}

const withChats = <T>(file: string, run: (db: NodeSqlite.DatabaseSync) => T) => {
  const db = new NodeSqlite.DatabaseSync(file);
  try {
    db.exec(`pragma busy_timeout=3000;
      create table if not exists chat_memory(thread text primary key, text text not null default '',
      provider text, updatedAt integer, turnOrdinal integer not null default 0,
      pendingTurns integer not null default 0, lastRun integer not null default 0,
      deliveredEpoch integer, deliveredText text);`);
    return run(db);
  } finally {
    db.close();
  }
};

const rowOf = (row: Record<string, NodeSqlite.SQLOutputValue> | undefined): ChatMemoryRow | null =>
  row
    ? {
        thread: String(row.thread),
        text: String(row.text),
        provider: row.provider == null ? null : String(row.provider),
        updatedAt: row.updatedAt == null ? null : Number(row.updatedAt),
        turnOrdinal: Number(row.turnOrdinal),
        pendingTurns: Number(row.pendingTurns),
        deliveredEpoch: row.deliveredEpoch == null ? null : Number(row.deliveredEpoch),
        deliveredText: row.deliveredText == null ? null : String(row.deliveredText),
      }
    : null;

/** The chat memory file of one machine: `<userdata>/memory/chats.sqlite`, folder mode 0700. */
export function chatMemory(dir: string) {
  const file = NodePath.join(dir, chatMemoryFileName);
  const open = <T>(run: (db: NodeSqlite.DatabaseSync) => T) => {
    NodeFS.mkdirSync(dir, { recursive: true, mode: 0o700 });
    return withChats(file, run);
  };
  const get = (db: NodeSqlite.DatabaseSync, thread: string) =>
    rowOf(db.prepare("select * from chat_memory where thread=?").get(thread));
  return {
    file,
    read: (thread: string) => (NodeFS.existsSync(file) ? open((db) => get(db, thread)) : null),
    /**
     * Counts a finished turn once, by its run ordinal, however often its completion is reported; a
     * trivial one leaves the cadence where it was.
     */
    recordTurn: (thread: string, material: boolean, runOrdinal: number) =>
      open((db) => {
        db.prepare(
          `insert into chat_memory(thread,pendingTurns,lastRun) values(?,?,?) on conflict(thread) do update
           set pendingTurns=pendingTurns+excluded.pendingTurns,lastRun=excluded.lastRun
           where excluded.lastRun>chat_memory.lastRun`,
        ).run(thread, Number(material), runOrdinal);
        return get(db, thread)!;
      }),
    write: (thread: string, text: string, provider: string, now: number, turnOrdinal: number) =>
      open((db) => {
        db.prepare(
          `insert into chat_memory(thread,text,provider,updatedAt,turnOrdinal,pendingTurns) values(?,?,?,?,?,0)
           on conflict(thread) do update set text=excluded.text,provider=excluded.provider,
           updatedAt=excluded.updatedAt,turnOrdinal=excluded.turnOrdinal,pendingTurns=0`,
        ).run(thread, text.slice(0, chatMemoryLimit), provider, now, turnOrdinal);
      }),
    /**
     * The text this epoch delivers. The first call after a switch or compaction freezes it, so the
     * provider gets it once under one key and a later summary does not send it again.
     */
    deliver: (thread: string, epoch: number) =>
      open((db) => {
        const row = get(db, thread);
        if (!row?.text) return null;
        if (row.deliveredEpoch === epoch) return row.deliveredText;
        db.prepare("update chat_memory set deliveredEpoch=?,deliveredText=? where thread=?").run(
          epoch,
          row.text,
          thread,
        );
        return row.text;
      }),
    forget: (thread: string) =>
      NodeFS.existsSync(file)
        ? open(
            (db) =>
              Number(db.prepare("delete from chat_memory where thread=?").run(thread).changes) > 0,
          )
        : false,
  };
}

const perThreadTables = ["nudges", "pendingCorrections", "note_path_delivery"] as const;

/**
 * Removes a deleted thread's own rows from every notes store in the folder: nudges, pending
 * corrections, path-rule deliveries and use records. Notes it proposed stay, like any note.
 */
export function forgetThreadInStores(dir: string, thread: string) {
  if (!NodeFS.existsSync(dir)) return 0;
  let removed = 0;
  for (const name of NodeFS.readdirSync(dir)) {
    if (!/^[0-9a-f]{64}\.sqlite$/.test(name)) continue;
    const db = new NodeSqlite.DatabaseSync(NodePath.join(dir, name));
    try {
      db.exec("pragma busy_timeout=3000");
      const tables = new Set(
        db
          .prepare("select name from sqlite_master where type='table'")
          .all()
          .map((row) => String(row.name)),
      );
      db.exec("begin immediate");
      for (const table of perThreadTables)
        if (tables.has(table))
          removed += Number(db.prepare(`delete from ${table} where thread=?`).run(thread).changes);
      if (tables.has("uses") && tables.has("notes"))
        for (const { key } of db.prepare("select key from notes").all()) {
          const chat = NodeCrypto.createHash("sha256")
            .update(JSON.stringify([String(key), thread]))
            .digest("hex");
          removed += Number(
            db.prepare("delete from uses where key=? and chat=?").run(String(key), chat).changes,
          );
        }
      db.exec("commit");
    } finally {
      db.close();
    }
  }
  return removed;
}

/**
 * Whether a finished turn changed anything worth a summary: it ran a tool or command, changed a
 * file, or replied with more than one line. A one-line reply does not count toward the cadence.
 */
export function isMaterialTurn(
  items: ReadonlyArray<{ readonly type: string; readonly text?: string | undefined }>,
) {
  return items.some(
    (item) =>
      ["command_execution", "dynamic_tool", "file_change", "subagent", "web_search"].includes(
        item.type,
      ) ||
      (item.type === "assistant_message" && (item.text ?? "").trim().includes("\n")),
  );
}

export interface ChatSummary {
  readonly goal: string;
  readonly decisions: ReadonlyArray<string>;
  readonly currentStep: string;
  readonly openItems: ReadonlyArray<string>;
  readonly files: ReadonlyArray<string>;
}

export function renderChatSummary(summary: ChatSummary) {
  const list = (title: string, items: ReadonlyArray<string>) =>
    items.length ? `\n${title}:\n${items.map((item) => `- ${item}`).join("\n")}` : "";
  const text =
    `Goal: ${summary.goal}` +
    list("Decisions", summary.decisions) +
    `\nCurrent step: ${summary.currentStep}` +
    list("Open items", summary.openItems) +
    (summary.files.length ? `\nFiles touched: ${summary.files.join(", ")}` : "");
  const bytes = Buffer.from(text);
  return bytes.byteLength <= chatMemoryLimit
    ? text
    : bytes.subarray(0, chatMemoryLimit).toString().replace(/�$/u, "");
}
