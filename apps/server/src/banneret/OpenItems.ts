// Banneret Hub: open items, an orchestrator's briefings for its person (docs/hub/prd/PRD-ORCH-thread-header.md, part E).
// Local state per workspace, never sent to a relay. A choice is delivered under a command id made from the item and its
// round, then saved: a crash between the two leaves the item open, and the retry de-duplicates.
import {
  CommandId,
  MessageId,
  OpenItemEntryInput,
  OpenItemError,
  isOpenItemClosed,
  type OpenItem,
  type OpenItemActInput,
  type OpenItemEntry,
  type OpenItemKind,
  type OpenItemOption,
  type OpenItemResolution,
  type OpenItemStatus,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";

import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";

/** One lock for every change, so two answers to one item never both deliver. */
const lock = Semaphore.makeUnsafe(1);

interface ItemRow {
  readonly id: string;
  readonly workspace: string;
  readonly thread_id: string;
  readonly project_id: string | null;
  readonly title: string;
  readonly kind: string;
  readonly status: string;
  readonly revision: number;
  readonly seen_revision: number;
  readonly round: number;
  readonly resolution: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}
interface EntryRow {
  readonly item_id: string;
  readonly seq: number;
  readonly at: string;
  readonly body: string;
}

const Body = Schema.fromJsonString(OpenItemEntryInput);
const Resolution = Schema.fromJsonString(
  Schema.Struct({
    action: Schema.Literals(["answer", "approve", "dismiss"]),
    by: Schema.Literals(["person", "orchestrator"]),
    at: Schema.String,
    text: Schema.optionalKey(Schema.String),
    option: Schema.optionalKey(Schema.String),
  }),
);
const encodeBody = Schema.encodeSync(Body);
const decodeBody = Schema.decodeSync(Body);
const encodeResolution = Schema.encodeSync(Resolution);
const decodeResolution = Schema.decodeSync(Resolution);

const fail = (code: OpenItemError["code"], message: string) => new OpenItemError({ code, message });
const notFound = () => fail("not_found", "That open item was not found.");

/** The options of the latest entry that gave any, numbered by position. */
const currentOptions = (entries: ReadonlyArray<OpenItemEntry>): ReadonlyArray<OpenItemOption> => {
  const latest = entries.findLast(
    (entry) => entry.options !== undefined && entry.options.length > 0,
  );
  return (latest?.options ?? []).map((option, index) => ({
    id: `o${index + 1}`,
    label: option.label,
    ...(option.detail !== undefined && { detail: option.detail }),
    recommended: option.recommended === true,
  }));
};

const checkEntry = (entry: OpenItemEntryInput) => {
  const parts =
    (entry.happened !== undefined ? 1 : 0) +
    (entry.findings?.length ?? 0) +
    (entry.options?.length ?? 0) +
    (entry.done?.length ?? 0) +
    (entry.links?.length ?? 0);
  if (parts === 0)
    return fail(
      "invalid",
      "A briefing entry needs what happened, findings, options, actions taken or links.",
    );
  if ((entry.options?.filter((option) => option.recommended === true).length ?? 0) > 1)
    return fail("invalid", "Mark at most one option as recommended.");
  return undefined;
};

/** What the orchestrator is told when its person decides. */
const deliveryText = (
  item: OpenItem,
  action: "answer" | "approve" | "dismiss",
  detail: { readonly text?: string | undefined; readonly option?: string | undefined },
) => {
  const head = `Open item "${item.title}" (${item.id})`;
  if (action === "dismiss")
    return `${head}: your person dismissed it. Do not raise it again unless something new happens.`;
  const lines: Array<string> = [];
  if (detail.option !== undefined) lines.push(`Chosen option: ${detail.option}`);
  if (detail.text !== undefined) lines.push(detail.text);
  const verdict = action === "approve" ? "approved it" : "answered";
  return `${head}: your person ${verdict}.${lines.length > 0 ? "\n\n" + lines.join("\n") : ""}`;
};

export type OpenItemStore = Effect.Success<typeof makeOpenItems>;

export const makeOpenItems = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const threads = yield* ThreadManagementService;
  yield* sql`CREATE TABLE IF NOT EXISTS banneret_open_items (
    id TEXT PRIMARY KEY NOT NULL,
    workspace TEXT NOT NULL,
    thread_id TEXT NOT NULL,
    project_id TEXT,
    title TEXT NOT NULL,
    kind TEXT NOT NULL,
    status TEXT NOT NULL,
    revision INTEGER NOT NULL,
    seen_revision INTEGER NOT NULL,
    round INTEGER NOT NULL,
    resolution TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`.pipe(Effect.orDie);
  yield* sql`CREATE INDEX IF NOT EXISTS banneret_open_items_workspace
    ON banneret_open_items (workspace, updated_at)`.pipe(Effect.orDie);
  // Entries are only ever inserted: the briefing is a record.
  yield* sql`CREATE TABLE IF NOT EXISTS banneret_open_item_entries (
    item_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    at TEXT NOT NULL,
    body TEXT NOT NULL,
    PRIMARY KEY (item_id, seq)
  )`.pipe(Effect.orDie);

  const now = Effect.map(DateTime.now, DateTime.formatIso);

  const assemble = (rows: ReadonlyArray<ItemRow>, entryRows: ReadonlyArray<EntryRow>) =>
    rows.map((row): OpenItem => {
      const briefing = entryRows
        .filter((entry) => entry.item_id === row.id)
        .map((entry): OpenItemEntry => ({
          seq: entry.seq,
          at: entry.at,
          ...decodeBody(entry.body),
        }));
      return {
        id: row.id as OpenItem["id"],
        workspace: row.workspace,
        thread: row.thread_id as ThreadId,
        project: row.project_id as ProjectId | null,
        title: row.title,
        kind: row.kind as OpenItemKind,
        status: row.status as OpenItemStatus,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        updated: row.revision > row.seen_revision,
        options: currentOptions(briefing),
        briefing,
        resolution: row.resolution === null ? null : decodeResolution(row.resolution),
      };
    });

  const readMany = (rows: ReadonlyArray<ItemRow>) =>
    rows.length === 0
      ? Effect.succeed([] as ReadonlyArray<OpenItem>)
      : sql<EntryRow>`SELECT item_id, seq, at, body FROM banneret_open_item_entries
          WHERE item_id IN ${sql.in(rows.map((row) => row.id))} ORDER BY item_id, seq`.pipe(
          Effect.orDie,
          Effect.map((entryRows) => assemble(rows, entryRows)),
        );

  const readRow = (id: string) =>
    sql<ItemRow>`SELECT * FROM banneret_open_items WHERE id = ${id}`.pipe(
      Effect.orDie,
      Effect.map((rows) => rows[0]),
    );
  const read = Effect.fn("BanneretOpenItems.read")(function* (id: string) {
    const row = yield* readRow(id);
    return row === undefined ? undefined : (yield* readMany([row]))[0];
  });
  const readExisting = Effect.fn("BanneretOpenItems.readExisting")(function* (id: string) {
    const item = yield* read(id);
    if (item === undefined) return yield* notFound();
    return item;
  });

  const appendEntry = (id: string, at: string, entry: OpenItemEntryInput) =>
    sql`INSERT INTO banneret_open_item_entries (item_id, seq, at, body)
      VALUES (${id},
        (SELECT COALESCE(MAX(seq), 0) + 1 FROM banneret_open_item_entries WHERE item_id = ${id}),
        ${at}, ${encodeBody(entry)})`;

  const create = (input: {
    readonly workspace: string;
    readonly thread: ThreadId;
    readonly project: ProjectId | null;
    readonly title: string;
    readonly kind: OpenItemKind;
    readonly entry: OpenItemEntryInput;
  }) =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        const problem = checkEntry(input.entry);
        if (problem) return yield* problem;
        const at = yield* now;
        const [made] = yield* sql<{
          readonly id: string;
        }>`SELECT 'oi_' || lower(hex(randomblob(12))) AS id`.pipe(Effect.orDie);
        const id = made!.id;
        yield* sql
          .withTransaction(
            Effect.gen(function* () {
              yield* sql`INSERT INTO banneret_open_items (id, workspace, thread_id, project_id, title,
                  kind, status, revision, seen_revision, round, resolution, created_at, updated_at)
                VALUES (${id}, ${input.workspace}, ${input.thread}, ${input.project}, ${input.title},
                  ${input.kind}, 'open', 1, 0, 0, NULL, ${at}, ${at})`;
              yield* appendEntry(id, at, input.entry);
            }),
          )
          .pipe(Effect.orDie);
        return yield* readExisting(id);
      }),
    );

  /** An orchestrator's own item: another thread's id reads as missing. */
  const own = Effect.fn("BanneretOpenItems.own")(function* (id: string, thread: ThreadId) {
    const item = yield* readExisting(id);
    if (item.thread !== thread) return yield* notFound();
    return item;
  });

  const update = (
    id: string,
    thread: ThreadId,
    patch: {
      readonly title?: string | undefined;
      readonly kind?: OpenItemKind | undefined;
      readonly entry?: OpenItemEntryInput | undefined;
    },
  ) =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        const item = yield* own(id, thread);
        if (isOpenItemClosed(item.status))
          return yield* fail(
            "closed",
            "That open item is closed. Your person can reopen it; or raise a new item if this is new.",
          );
        if (patch.entry !== undefined) {
          const problem = checkEntry(patch.entry);
          if (problem) return yield* problem;
        }
        if (patch.title === undefined && patch.kind === undefined && patch.entry === undefined)
          return yield* fail("invalid", "Give a new title, kind or briefing entry.");
        const at = yield* now;
        yield* sql
          .withTransaction(
            Effect.gen(function* () {
              yield* sql`UPDATE banneret_open_items SET revision = revision + 1, updated_at = ${at},
                  title = ${patch.title ?? item.title}, kind = ${patch.kind ?? item.kind},
                  status = 'open'
                WHERE id = ${id}`;
              if (patch.entry !== undefined) yield* appendEntry(id, at, patch.entry);
            }),
          )
          .pipe(Effect.orDie);
        return yield* readExisting(id);
      }),
    );

  /** The orchestrator withdraws its own item. It never records the person's answer. */
  const withdraw = (id: string, thread: ThreadId) =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        const item = yield* own(id, thread);
        if (item.status === "dismissed") return item;
        if (isOpenItemClosed(item.status))
          return yield* fail("closed", "Your person already settled that open item.");
        const at = yield* now;
        const resolution: OpenItemResolution = { action: "dismiss", by: "orchestrator", at };
        yield* sql`UPDATE banneret_open_items SET status = 'dismissed', revision = revision + 1,
            resolution = ${encodeResolution(resolution)}, updated_at = ${at} WHERE id = ${id}`.pipe(
          Effect.orDie,
        );
        return yield* readExisting(id);
      }),
    );

  const list = Effect.fn("BanneretOpenItems.list")(function* (input: {
    readonly workspace: string;
    readonly thread?: ThreadId | undefined;
    readonly show?: "open" | "closed" | "all" | undefined;
  }) {
    const rows = yield* sql<ItemRow>`SELECT * FROM banneret_open_items
      WHERE workspace = ${input.workspace} ORDER BY updated_at DESC, id DESC`.pipe(Effect.orDie);
    const show = input.show ?? "open";
    const items = yield* readMany(
      rows.filter(
        (row) =>
          (input.thread === undefined || row.thread_id === input.thread) &&
          (show === "all" ||
            isOpenItemClosed(row.status as OpenItemStatus) === (show === "closed")),
      ),
    );
    return items;
  });

  /** Delivers the choice to the thread that raised the item, then saves it. */
  const deliver = Effect.fn("BanneretOpenItems.deliver")(function* (
    item: OpenItem,
    round: number,
    text: string,
  ) {
    const failed = fail(
      "delivery_failed",
      "The orchestrator thread could not be reached, so the item stays open.",
    );
    const target = yield* threads.getThreadShell(item.thread).pipe(Effect.mapError(() => failed));
    if (!target || target.deletedAt !== null) return yield* failed;
    const key = `open-item-${item.id}-${round}`;
    yield* threads
      .sendToThread({
        threadId: item.thread,
        projectId: target.projectId,
        commandId: CommandId.make(key),
        messageId: MessageId.make(key),
        text,
        attachments: [],
        mode: "queue",
        createdBy: "user",
        creationSource: "web",
      })
      .pipe(Effect.mapError(() => failed));
  });

  /** The person's choice. The caller has already checked that this is a person's session. */
  const act = (input: OpenItemActInput) =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        const row = yield* readRow(input.id);
        if (row === undefined || row.workspace !== input.workspaceId) return yield* notFound();
        const item = (yield* readMany([row]))[0]!;
        const round = row.round;
        const at = yield* now;
        const save = (
          status: OpenItemStatus,
          resolution: OpenItemResolution | null,
          round: number,
        ) =>
          sql`UPDATE banneret_open_items SET status = ${status}, round = ${round},
              resolution = ${resolution === null ? null : encodeResolution(resolution)},
              seen_revision = revision, updated_at = ${at} WHERE id = ${input.id}`.pipe(
            Effect.orDie,
            Effect.andThen(readExisting(input.id)),
          );
        if (input.action === "seen") {
          yield* sql`UPDATE banneret_open_items SET seen_revision = revision WHERE id = ${input.id}`.pipe(
            Effect.orDie,
          );
          return yield* readExisting(input.id);
        }
        if (input.action === "reopen") {
          if (!isOpenItemClosed(item.status))
            return yield* fail("invalid", "That open item is not closed.");
          return yield* save("open", null, round);
        }
        if (isOpenItemClosed(item.status))
          return yield* fail("closed", `That open item is already ${item.status}.`);
        if (input.action === "decideLater") return yield* save("decided_later", null, round);
        const chosen =
          input.option === undefined
            ? undefined
            : item.options.find((option) => option.id === input.option);
        if (input.option !== undefined && chosen === undefined)
          return yield* fail("invalid", "That option is not one of the item's options.");
        const action = input.action;
        if (action === "answer" && chosen === undefined && input.text === undefined)
          return yield* fail("invalid", "Write an answer or choose an option.");
        const option =
          chosen?.label ??
          (action === "approve"
            ? item.options.find((entry) => entry.recommended)?.label
            : undefined);
        const resolution: OpenItemResolution = {
          action,
          by: "person",
          at,
          ...(input.text !== undefined && { text: input.text }),
          ...(option !== undefined && { option }),
        };
        yield* deliver(item, round + 1, deliveryText(item, action, { text: input.text, option }));
        return yield* save(
          action === "answer" ? "answered" : action === "approve" ? "approved" : "dismissed",
          resolution,
          round + 1,
        );
      }),
    );

  return { create, update, withdraw, list, read, act };
});
