// Banneret Hub: open items, an orchestrator's briefings for its person (docs/hub/prd/PRD-ORCH-thread-header.md, part E).
// Local state per workspace, never sent to a relay. An item belongs to a workspace and to the role that raised it (the
// main orchestrator, or the orchestrator of one project), not to a thread. A choice is delivered to the role's current
// thread under a command id made from the item, its round and that thread, then saved.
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
  type OpenItemList,
  type OpenItemListInput,
  type OpenItemOption,
  type OpenItemResolution,
  type OpenItemRole,
  type OpenItemStatus,
  type OpenItemSummary,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";

import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { VerifiedInputAuthor } from "./messageProvenance.ts";

/** One lock for every change, so two answers to one item never both deliver. */
const lock = Semaphore.makeUnsafe(1);

/** A closed item is kept this long, then removed with its briefing. */
const OPEN_ITEM_RETENTION_DAYS = 30;
/** Past this many entries, the middle of a briefing is folded into one summary entry. */
export const OPEN_ITEM_ENTRY_CAP = 60;
const ENTRY_TAIL = 30;
const SUMMARY_MAX = 3800;

/** What an orchestrator thread holds now, in one workspace: the roles it may act for. */
export interface OpenItemHolder {
  readonly workspace: string;
  readonly main: boolean;
  readonly projects: ReadonlyArray<ProjectId>;
}

interface ItemRow {
  readonly id: string;
  readonly workspace: string;
  readonly thread_id: string;
  readonly role: string;
  readonly project_id: string | null;
  readonly title: string;
  readonly kind: string;
  readonly status: string;
  readonly revision: number;
  readonly seen_revision: number;
  readonly round: number;
  readonly option_counter: number;
  readonly resolution: string | null;
  readonly created_at: string;
  readonly updated_at: string;
  readonly closed_at: string | null;
  readonly entries?: number;
  readonly latest?: string | null;
}
interface EntryRow {
  readonly item_id: string;
  readonly seq: number;
  readonly at: string;
  readonly body: string;
}

const StoredBody = Schema.fromJsonString(
  Schema.Struct({
    ...OpenItemEntryInput.fields,
    options: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          id: Schema.String,
          label: Schema.String,
          detail: Schema.optionalKey(Schema.String),
          recommended: Schema.optionalKey(Schema.Boolean),
        }),
      ),
    ),
    summarised: Schema.optionalKey(Schema.Boolean),
  }),
);
const Resolution = Schema.fromJsonString(
  Schema.Struct({
    action: Schema.Literals(["answer", "approve", "dismiss"]),
    by: Schema.Literals(["person", "orchestrator"]),
    at: Schema.String,
    text: Schema.optionalKey(Schema.String),
    option: Schema.optionalKey(Schema.String),
  }),
);
const encodeBody = Schema.encodeSync(StoredBody);
const decodeBody = Schema.decodeSync(StoredBody);
const encodeResolution = Schema.encodeSync(Resolution);
const decodeResolution = Schema.decodeSync(Resolution);

const fail = (code: OpenItemError["code"], message: string) => new OpenItemError({ code, message });
const notFound = () => fail("not_found", "That open item was not found.");
const stale = () => fail("stale", "The item was updated. Review it again.");

/** A list row's one line, so a list stays small however long a briefing is. */
const ROW_LINE_MAX = 200;
const oneLine = (text: string | undefined): Pick<OpenItemSummary, "summary"> => {
  const line = text?.replace(/\s+/g, " ").trim();
  return line ? { summary: line.slice(0, ROW_LINE_MAX) } : {};
};

const currentOptions = (entries: ReadonlyArray<OpenItemEntry>): ReadonlyArray<OpenItemOption> => {
  const latest = entries.findLast(
    (entry) => entry.options !== undefined && entry.options.length > 0,
  );
  return (latest?.options ?? []).map((option) => ({
    id: option.id,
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
  item: OpenItemSummary,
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

const summarise = (rows: ReadonlyArray<EntryRow>) => {
  const lines = rows.map((row) => {
    const body = decodeBody(row.body);
    const said = body.happened ?? body.findings?.[0] ?? body.done?.[0] ?? "(no text)";
    return `${row.at}: ${said.slice(0, 150)}`;
  });
  let text = `${rows.length} earlier entries, summarised. ` + lines.join(" | ");
  if (text.length > SUMMARY_MAX) text = text.slice(0, SUMMARY_MAX - 1) + "…";
  return text;
};

export type OpenItemStore = Effect.Success<typeof makeOpenItems>;

export const makeOpenItems = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const threads = yield* ThreadManagementService;
  yield* sql`CREATE TABLE IF NOT EXISTS banneret_open_items (
    id TEXT PRIMARY KEY NOT NULL,
    workspace TEXT NOT NULL,
    thread_id TEXT NOT NULL,
    role TEXT NOT NULL,
    project_id TEXT,
    title TEXT NOT NULL,
    kind TEXT NOT NULL,
    status TEXT NOT NULL,
    revision INTEGER NOT NULL,
    seen_revision INTEGER NOT NULL,
    round INTEGER NOT NULL,
    option_counter INTEGER NOT NULL,
    resolution TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    closed_at TEXT
  )`.pipe(Effect.orDie);
  yield* sql`CREATE INDEX IF NOT EXISTS banneret_open_items_workspace
    ON banneret_open_items (workspace, updated_at, id)`.pipe(Effect.orDie);
  yield* sql`CREATE TABLE IF NOT EXISTS banneret_open_item_entries (
    item_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    at TEXT NOT NULL,
    body TEXT NOT NULL,
    PRIMARY KEY (item_id, seq)
  )`.pipe(Effect.orDie);

  const now = Effect.map(DateTime.now, DateTime.formatIso);

  /** `latest` is the newest entry that says something: its first words are the row's one line. */
  const summaryOf = (
    row: ItemRow,
    entries: number,
    latest?: Pick<OpenItemEntry, "happened" | "findings">,
  ): OpenItemSummary => ({
    ...oneLine(latest?.happened ?? latest?.findings?.[0]),
    id: row.id as OpenItemSummary["id"],
    workspace: row.workspace,
    thread: row.thread_id as ThreadId,
    role: row.role as OpenItemRole,
    project: row.project_id as ProjectId | null,
    title: row.title,
    kind: row.kind as OpenItemKind,
    status: row.status as OpenItemStatus,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    updated: row.revision > row.seen_revision,
    revision: row.revision,
    entries,
    resolution: row.resolution === null ? null : decodeResolution(row.resolution),
  });

  const entryRows = (id: string) =>
    sql<EntryRow>`SELECT item_id, seq, at, body FROM banneret_open_item_entries
      WHERE item_id = ${id} ORDER BY seq`.pipe(Effect.orDie);
  const readRow = (id: string) =>
    sql<ItemRow>`SELECT * FROM banneret_open_items WHERE id = ${id}`.pipe(
      Effect.orDie,
      Effect.map((rows) => rows[0]),
    );
  /** The whole item, with its briefing. */
  const full = Effect.fn("BanneretOpenItems.full")(function* (row: ItemRow) {
    const briefing = (yield* entryRows(row.id)).map((entry): OpenItemEntry => ({
      seq: entry.seq,
      at: entry.at,
      ...decodeBody(entry.body),
    }));
    return {
      ...summaryOf(
        row,
        briefing.length,
        briefing.findLast((entry) => entry.happened ?? entry.findings?.[0]),
      ),
      options: currentOptions(briefing),
      briefing,
    } satisfies OpenItem;
  });
  const read = Effect.fn("BanneretOpenItems.read")(function* (id: string) {
    const row = yield* readRow(id);
    return row === undefined ? undefined : yield* full(row);
  });
  const readExisting = Effect.fn("BanneretOpenItems.readExisting")(function* (id: string) {
    const item = yield* read(id);
    if (item === undefined) return yield* notFound();
    return item;
  });

  /** May this thread's roles see and change the item? Another workspace's item reads as missing. */
  const permitted = (row: ItemRow, holder: OpenItemHolder) =>
    row.workspace === holder.workspace &&
    (holder.main ||
      (row.role === "project" && holder.projects.includes(row.project_id as ProjectId)));
  /** Changing is the role's own: the main's items are the main's, a project's its orchestrator's. */
  const changeable = (row: ItemRow, holder: OpenItemHolder) =>
    row.workspace === holder.workspace &&
    (row.role === "main" ? holder.main : holder.projects.includes(row.project_id as ProjectId));
  const visibleRow = Effect.fn("BanneretOpenItems.visibleRow")(function* (
    id: string,
    holder: OpenItemHolder,
    allowed: typeof permitted,
  ) {
    const row = yield* readRow(id);
    if (row === undefined || !allowed(row, holder)) return yield* notFound();
    return row;
  });

  /**
   * Gives each option a stable id: a label already offered keeps its id, a new one takes the next
   * number, and a number is never used twice in one item.
   */
  const identify = (
    previous: ReadonlyArray<OpenItemOption>,
    counter: number,
    entry: OpenItemEntryInput,
  ) => {
    let next = counter;
    const options = entry.options?.map((option) => ({
      id: previous.find((known) => known.label === option.label)?.id ?? `o${++next}`,
      ...option,
    }));
    return {
      counter: next,
      entry: { ...entry, ...(options === undefined ? {} : { options }) },
    };
  };

  const appendEntry = (id: string, at: string, entry: OpenItemEntry | Record<string, unknown>) =>
    sql`INSERT INTO banneret_open_item_entries (item_id, seq, at, body)
      VALUES (${id},
        (SELECT COALESCE(MAX(seq), 0) + 1 FROM banneret_open_item_entries WHERE item_id = ${id}),
        ${at}, ${encodeBody(entry as never)})`;

  /** Folds the middle of a long briefing into one entry. Keeps the first, the entry with the current options and the latest. */
  const compact = Effect.fn("BanneretOpenItems.compact")(function* (id: string) {
    const rows = yield* entryRows(id);
    if (rows.length <= OPEN_ITEM_ENTRY_CAP) return;
    const withOptions = rows.findLast((row) => (decodeBody(row.body).options?.length ?? 0) > 0);
    const keep = new Set([
      rows[0]!.seq,
      ...(withOptions ? [withOptions.seq] : []),
      ...rows.slice(-ENTRY_TAIL).map((row) => row.seq),
    ]);
    const folded = rows.filter((row) => !keep.has(row.seq));
    if (folded.length === 0) return;
    const first = folded[0]!;
    yield* sql`DELETE FROM banneret_open_item_entries WHERE item_id = ${id}
      AND seq IN ${sql.in(folded.map((row) => row.seq))}`.pipe(Effect.orDie);
    yield* sql`INSERT INTO banneret_open_item_entries (item_id, seq, at, body)
      VALUES (${id}, ${first.seq}, ${first.at},
        ${encodeBody({ happened: summarise(folded), summarised: true })})`.pipe(Effect.orDie);
  });

  /** Removes closed items past their retention, with their briefings. */
  const sweep = Effect.fn("BanneretOpenItems.sweep")(function* () {
    const cutoff = DateTime.formatIso(
      DateTime.subtract(yield* DateTime.now, { days: OPEN_ITEM_RETENTION_DAYS }),
    );
    yield* sql`DELETE FROM banneret_open_item_entries WHERE item_id IN
      (SELECT id FROM banneret_open_items WHERE closed_at IS NOT NULL AND closed_at < ${cutoff})`.pipe(
      Effect.orDie,
    );
    yield* sql`DELETE FROM banneret_open_items WHERE closed_at IS NOT NULL AND closed_at < ${cutoff}`.pipe(
      Effect.orDie,
    );
  });

  const create = (input: {
    readonly id?: string;
    readonly holder: OpenItemHolder;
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
        // A project orchestrator reports for a project it holds; the main reports for the workspace.
        const role: OpenItemRole = input.holder.main ? "main" : "project";
        if (role === "project" && !input.holder.projects.includes(input.project!))
          return yield* fail("invalid", "A project orchestrator reports on its own project.");
        yield* sweep();
        const at = yield* now;
        const id =
          input.id ??
          (yield* sql<{
            readonly id: string;
          }>`SELECT 'oi_' || lower(hex(randomblob(12))) AS id`.pipe(Effect.orDie))[0]!.id;
        if (input.id && (yield* readRow(id))) return yield* readExisting(id);
        const first = identify([], 0, input.entry);
        yield* sql
          .withTransaction(
            Effect.gen(function* () {
              yield* sql`INSERT INTO banneret_open_items (id, workspace, thread_id, role, project_id,
                  title, kind, status, revision, seen_revision, round, option_counter, resolution,
                  created_at, updated_at, closed_at)
                VALUES (${id}, ${input.holder.workspace}, ${input.thread}, ${role}, ${input.project},
                  ${input.title}, ${input.kind}, 'open', 1, 0, 0, ${first.counter}, NULL, ${at}, ${at},
                  NULL)`;
              yield* appendEntry(id, at, first.entry);
            }),
          )
          .pipe(Effect.orDie);
        return yield* readExisting(id);
      }),
    );

  const update = (
    id: string,
    holder: OpenItemHolder,
    patch: {
      readonly title?: string | undefined;
      readonly kind?: OpenItemKind | undefined;
      readonly entry?: OpenItemEntryInput | undefined;
    },
  ) =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        const row = yield* visibleRow(id, holder, changeable);
        const item = yield* full(row);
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
        const entry =
          patch.entry === undefined
            ? undefined
            : identify(item.options, row.option_counter, patch.entry);
        yield* sql
          .withTransaction(
            Effect.gen(function* () {
              yield* sql`UPDATE banneret_open_items SET revision = revision + 1, updated_at = ${at},
                  title = ${patch.title ?? item.title}, kind = ${patch.kind ?? item.kind},
                  status = 'open', option_counter = ${entry?.counter ?? row.option_counter}
                WHERE id = ${id}`;
              if (entry !== undefined) yield* appendEntry(id, at, entry.entry);
              yield* compact(id);
            }),
          )
          .pipe(Effect.orDie);
        return yield* readExisting(id);
      }),
    );

  /** The role withdraws its own item. It never records the person's answer. */
  const withdraw = (id: string, holder: OpenItemHolder) =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        const row = yield* visibleRow(id, holder, changeable);
        if (row.status === "dismissed") return yield* full(row);
        if (isOpenItemClosed(row.status as OpenItemStatus))
          return yield* fail("closed", "Your person already settled that open item.");
        const at = yield* now;
        const resolution: OpenItemResolution = { action: "dismiss", by: "orchestrator", at };
        yield* sql`UPDATE banneret_open_items SET status = 'dismissed', revision = revision + 1,
            resolution = ${encodeResolution(resolution)}, updated_at = ${at}, closed_at = ${at}
          WHERE id = ${id}`.pipe(Effect.orDie);
        return yield* readExisting(id);
      }),
    );

  /** One item in full, for a role that may see it. */
  const get = Effect.fn("BanneretOpenItems.get")(function* (id: string, holder: OpenItemHolder) {
    return yield* full(yield* visibleRow(id, holder, permitted));
  });

  /** A page of summaries, newest change first. With a holder, only what its roles may see. */
  const list = Effect.fn("BanneretOpenItems.list")(function* (input: {
    readonly workspace: string;
    readonly holder?: OpenItemHolder | undefined;
    readonly show?: OpenItemListInput["show"] | undefined;
    readonly cursor?: string | undefined;
    readonly limit?: number | undefined;
  }) {
    yield* sweep();
    if (input.holder !== undefined && input.holder.workspace !== input.workspace)
      return { items: [], nextCursor: null } satisfies OpenItemList;
    const limit = input.limit ?? 50;
    const [cursorAt, cursorId] = (input.cursor ?? "").split("|");
    const hasCursor = cursorAt !== undefined && cursorId !== undefined && cursorAt !== "";
    const everything = input.holder === undefined || input.holder.main ? 1 : 0;
    const projects = input.holder?.projects ?? [];
    const show = input.show ?? "open";
    const rows = yield* sql<ItemRow>`SELECT i.*,
        (SELECT COUNT(*) FROM banneret_open_item_entries e WHERE e.item_id = i.id) AS entries,
        (SELECT e.body FROM banneret_open_item_entries e WHERE e.item_id = i.id
          AND (json_extract(e.body, '$.happened') IS NOT NULL
            OR json_extract(e.body, '$.findings[0]') IS NOT NULL)
          ORDER BY e.seq DESC LIMIT 1) AS latest
      FROM banneret_open_items i
      WHERE i.workspace = ${input.workspace}
        AND (${everything} = 1 OR (i.role = 'project' AND i.project_id IN ${sql.in(projects)}))
        AND (${show} = 'all'
          OR (i.status IN ('answered', 'approved', 'dismissed')) = (${show} = 'closed'))
        AND (${hasCursor ? 0 : 1} = 1 OR i.updated_at < ${cursorAt ?? ""}
          OR (i.updated_at = ${cursorAt ?? ""} AND i.id < ${cursorId ?? ""}))
      ORDER BY i.updated_at DESC, i.id DESC LIMIT ${limit + 1}`.pipe(Effect.orDie);
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return {
      items: page.map((row) =>
        summaryOf(row, row.entries ?? 0, row.latest ? decodeBody(row.latest) : undefined),
      ),
      nextCursor: rows.length > limit && last ? `${last.updated_at}|${last.id}` : null,
    } satisfies OpenItemList;
  });

  /** Delivers the choice to the thread that holds the item's role now. */
  const deliver = Effect.fn("BanneretOpenItems.deliver")(function* (
    item: OpenItemSummary,
    to: ThreadId | undefined,
    round: number,
    text: string,
  ) {
    const failed = fail(
      "delivery_failed",
      "No orchestrator thread holds this role right now, so the item stays open.",
    );
    if (to === undefined) return yield* failed;
    const target = yield* threads.getThreadShell(to).pipe(Effect.mapError(() => failed));
    if (!target || target.deletedAt !== null) return yield* failed;
    const key = `open-item-${item.id}-${round}-${to}`;
    yield* threads
      .sendToThread({
        threadId: to,
        projectId: target.projectId,
        commandId: CommandId.make(key),
        messageId: MessageId.make(key),
        text,
        attachments: [],
        mode: "queue",
        createdBy: "user",
        creationSource: "server",
      })
      .pipe(
        Effect.provideService(VerifiedInputAuthor, "user"),
        Effect.mapError(() => failed),
      );
  });

  /**
   * The person's choice. The caller has already checked that this is a person's session, and
   * `holderOf` names the thread that holds the item's role now.
   */
  const act = (
    input: OpenItemActInput,
    holderOf: (item: OpenItemSummary) => Effect.Effect<ThreadId | undefined>,
  ) =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        const row = yield* readRow(input.id);
        if (row === undefined || row.workspace !== input.workspaceId) return yield* notFound();
        const round = row.round;
        const at = yield* now;
        const save = (
          status: OpenItemStatus,
          resolution: OpenItemResolution | null,
          round: number,
        ) => {
          // Reopening starts a new decision. Another window may still have the previous one.
          const revision = status === "open" ? row.revision + 1 : row.revision;
          return sql`UPDATE banneret_open_items SET status = ${status}, round = ${round},
              resolution = ${resolution === null ? null : encodeResolution(resolution)},
              closed_at = ${isOpenItemClosed(status) ? at : null},
              revision = ${revision}, seen_revision = ${revision} WHERE id = ${input.id}`.pipe(
            Effect.orDie,
            Effect.andThen(readExisting(input.id)),
          );
        };
        if (input.action === "open" || input.action === "seen") {
          yield* sql`UPDATE banneret_open_items SET seen_revision = revision WHERE id = ${input.id}`.pipe(
            Effect.orDie,
          );
          return yield* readExisting(input.id);
        }
        if (input.action === "reopen") {
          if (!isOpenItemClosed(row.status as OpenItemStatus))
            return yield* fail("invalid", "That open item is not closed.");
          if (input.revision !== row.revision) return yield* stale();
          return yield* save("open", null, round);
        }
        if (isOpenItemClosed(row.status as OpenItemStatus))
          return yield* fail("closed", `That open item is already ${row.status}.`);
        // Every decision names the revision the person saw.
        if (input.revision !== row.revision) return yield* stale();
        if (row.kind === "report") {
          if (input.action !== "dismiss")
            return yield* fail("invalid", "A report can only be dismissed.");
          return yield* save("dismissed", { action: "dismiss", by: "person", at }, round);
        }
        if (input.action === "decideLater") return yield* save("decided_later", null, round);
        const item = yield* full(row);
        const chosen =
          input.option === undefined
            ? undefined
            : item.options.find((option) => option.id === input.option);
        if (input.option !== undefined && chosen === undefined) return yield* stale();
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
        yield* deliver(
          item,
          yield* holderOf(item),
          round + 1,
          deliveryText(item, action, { text: input.text, option }),
        );
        return yield* save(
          action === "answer" ? "answered" : action === "approve" ? "approved" : "dismissed",
          resolution,
          round + 1,
        );
      }),
    );

  return { create, update, withdraw, get, list, read, act };
});
