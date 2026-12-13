import { expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { ProjectId, ThreadId, type OpenItem, type OpenItemActInput } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import {
  ThreadManagementService,
  type ThreadManagementSendInput,
  ThreadManagementThreadNotFoundError,
} from "../orchestration-v2/ThreadManagementService.ts";
import { makeOpenItems, OPEN_ITEM_ENTRY_CAP, type OpenItemHolder } from "./OpenItems.ts";

const THREAD = ThreadId.make("main-thread");
const NEW_MAIN = ThreadId.make("new-main-thread");
const PROJECT = ProjectId.make("project-a");
const OTHER_PROJECT = ProjectId.make("project-b");

const main = (workspace = "personal"): OpenItemHolder => ({ workspace, main: true, projects: [] });
const projectOf = (project: ProjectId, workspace = "personal"): OpenItemHolder => ({
  workspace,
  main: false,
  projects: [project],
});
const holds = (thread: ThreadId | undefined) => () => Effect.succeed(thread);

/** One database and one thread store whose sends are recorded, or refused while `unreachable` is set. */
const harness = Effect.gen(function* () {
  const sent: Array<ThreadManagementSendInput> = [];
  const state = { unreachable: false };
  const threads = Layer.mock(ThreadManagementService)({
    getThreadShell: (id) =>
      Effect.succeed(state.unreachable ? null : { ...liveThreadShell(id), projectId: PROJECT }),
    sendToThread: (input) =>
      state.unreachable
        ? Effect.fail(
            new ThreadManagementThreadNotFoundError({
              projectId: input.projectId,
              threadId: input.threadId,
            }),
          )
        : Effect.sync(() => {
            sent.push(input);
            return {} as never;
          }),
  });
  const services = yield* Layer.build(
    Layer.merge(NodeSqliteClient.layer({ filename: ":memory:" }), threads),
  );
  const store = yield* makeOpenItems.pipe(Effect.provideContext(services));
  const raise = (
    title: string,
    entry: Parameters<typeof store.create>[0]["entry"] = brief,
    holder = main(),
    kind: "answer" | "approve" | "decide" = "answer",
    project: ProjectId | null = null,
  ) => store.create({ holder, thread: THREAD, project, title, kind, entry });
  const decide = (
    item: Pick<OpenItem, "id" | "workspace" | "revision">,
    action: OpenItemActInput["action"],
    extra: Partial<OpenItemActInput> = {},
    to: ThreadId | null = THREAD,
  ) =>
    store.act(
      {
        workspaceId: item.workspace,
        id: item.id as never,
        action,
        revision: item.revision,
        ...extra,
      },
      holds(to ?? undefined),
    );
  return { store, sent, state, raise, decide };
});
const brief = { happened: "The build is red.", findings: ["Two tests fail."] };

it.effect("keeps one item whose briefing only grows, and option ids that stay put", () =>
  Effect.gen(function* () {
    const { store, raise } = yield* harness;
    const created = yield* raise("Red build", {
      ...brief,
      options: [{ label: "Revert" }, { label: "Fix forward", recommended: true }],
    });
    expect(created).toMatchObject({ status: "open", updated: true, project: null, role: "main" });
    expect(created.options.map((o) => [o.id, o.label, o.recommended])).toEqual([
      ["o1", "Revert", false],
      ["o2", "Fix forward", true],
    ]);
    yield* store.update(created.id, main(), { entry: { done: ["Paused the merge queue."] } });
    // A label already offered keeps its id; a new one never takes a number used before.
    const third = yield* store.update(created.id, main(), {
      entry: { options: [{ label: "Hold" }, { label: "Fix forward", recommended: true }] },
    });
    expect(third.options.map((o) => [o.id, o.label])).toEqual([
      ["o3", "Hold"],
      ["o2", "Fix forward"],
    ]);
    const fourth = yield* store.update(created.id, main(), {
      entry: { options: [{ label: "Revert" }] },
    });
    expect(fourth.options.map((o) => [o.id, o.label])).toEqual([["o4", "Revert"]]);
    expect(fourth.briefing.map((entry) => entry.seq)).toEqual([1, 2, 3, 4]);
    expect(fourth.briefing[0]).toMatchObject(brief);
    expect((yield* store.list({ workspace: "personal", show: "all" })).items).toHaveLength(1);
  }),
);

it.effect("gives a list row one line: the newest thing the briefing says", () =>
  Effect.gen(function* () {
    const { store, raise } = yield* harness;
    const created = yield* raise("Red build");
    const line = Effect.map(
      store.list({ workspace: "personal" }),
      (listed) => listed.items[0]!.summary,
    );
    expect([created.summary, yield* line]).toEqual(["The build is red.", "The build is red."]);
    // An entry that only records an action or a link says nothing new for the row.
    yield* store.update(created.id, main(), { entry: { done: ["Paused the merge queue."] } });
    expect(yield* line).toBe("The build is red.");
    const long = `Both tests\nfail ${"again ".repeat(60)}`;
    const updated = yield* store.update(created.id, main(), { entry: { findings: [long] } });
    expect(updated.summary).toBe(yield* line);
    expect(updated.summary).toMatch(/^Both tests fail again /);
    expect(updated.summary).toHaveLength(200);
  }),
);

it.effect("refuses an empty entry and two recommended options", () =>
  Effect.gen(function* () {
    const { raise } = yield* harness;
    const make = (entry: Parameters<typeof raise>[1]) => raise("T", entry).pipe(Effect.flip);
    expect((yield* make({})).code).toBe("invalid");
    expect((yield* make({ findings: [] })).code).toBe("invalid");
    expect(
      (yield* make({
        options: [
          { label: "A", recommended: true },
          { label: "B", recommended: true },
        ],
      })).code,
    ).toBe("invalid");
  }),
);

it.effect("lists summaries a page at a time, newest change first, per workspace", () =>
  Effect.gen(function* () {
    const { store, raise } = yield* harness;
    const first = yield* raise("first");
    yield* TestClock.adjust("1 second");
    yield* raise("second");
    yield* TestClock.adjust("1 second");
    yield* raise("third");
    yield* raise("theirs", brief, main("company-1"));
    yield* TestClock.adjust("1 second");
    yield* store.update(first.id, main(), { title: "first, again" });
    const page = yield* store.list({ workspace: "personal", limit: 2 });
    expect(page.items.map((i) => i.title)).toEqual(["first, again", "third"]);
    expect(page.items[0]).not.toHaveProperty("briefing");
    expect(page.items[0]).toMatchObject({ entries: 1, revision: 2 });
    expect(page.nextCursor).not.toBeNull();
    const rest = yield* store.list({ workspace: "personal", limit: 2, cursor: page.nextCursor! });
    expect(rest.items.map((i) => i.title)).toEqual(["second"]);
    expect(rest.nextCursor).toBeNull();
    expect((yield* store.list({ workspace: "company-1" })).items.map((i) => i.title)).toEqual([
      "theirs",
    ]);
    expect((yield* store.list({ workspace: "company-2" })).items).toEqual([]);
  }),
);

it.effect("an item belongs to its workspace and role, not to a thread", () =>
  Effect.gen(function* () {
    const { store, raise } = yield* harness;
    const mains = yield* raise("main's", brief, main("company-1"));
    const projects = yield* raise(
      "project's",
      brief,
      projectOf(PROJECT, "company-1"),
      "answer",
      PROJECT,
    );
    // The thread moved into another workspace, or lost the role: it reads and changes nothing here.
    for (const holder of [
      main("personal"),
      projectOf(PROJECT, "personal"),
      { workspace: "company-1", main: false, projects: [] },
    ]) {
      for (const item of [mains, projects]) {
        expect((yield* store.get(item.id, holder).pipe(Effect.flip)).code).toBe("not_found");
        expect((yield* store.update(item.id, holder, { title: "x" }).pipe(Effect.flip)).code).toBe(
          "not_found",
        );
        expect((yield* store.withdraw(item.id, holder).pipe(Effect.flip)).code).toBe("not_found");
      }
      expect((yield* store.list({ workspace: "company-1", holder })).items).toEqual([]);
    }
    // The current main reads the whole workspace but changes only the main's own items; a project
    // orchestrator sees and changes only its project's.
    expect(
      (yield* store.list({ workspace: "company-1", holder: main("company-1") })).items,
    ).toHaveLength(2);
    expect((yield* store.get(projects.id, main("company-1"))).title).toBe("project's");
    expect(
      (yield* store.update(projects.id, main("company-1"), { title: "x" }).pipe(Effect.flip)).code,
    ).toBe("not_found");
    const own = projectOf(PROJECT, "company-1");
    expect(
      (yield* store.list({ workspace: "company-1", holder: own })).items.map((i) => i.title),
    ).toEqual(["project's"]);
    expect((yield* store.update(projects.id, own, { title: "project's, again" })).title).toBe(
      "project's, again",
    );
    expect((yield* store.update(mains.id, own, { title: "x" }).pipe(Effect.flip)).code).toBe(
      "not_found",
    );
    const other = projectOf(OTHER_PROJECT, "company-1");
    expect((yield* store.get(projects.id, other).pipe(Effect.flip)).code).toBe("not_found");
    // A project orchestrator reports only for a project it holds.
    expect((yield* raise("x", brief, other, "answer", PROJECT).pipe(Effect.flip)).code).toBe(
      "invalid",
    );
  }),
);

it.effect("delivers an answer to the thread that holds the role now, then closes the item", () =>
  Effect.gen(function* () {
    const { raise, decide, sent } = yield* harness;
    const item = yield* raise("Which database?", {
      ...brief,
      options: [{ label: "SQLite" }, { label: "Postgres" }],
    });
    const answered = yield* decide(
      item,
      "answer",
      { option: "o2", text: "Postgres, for the team." },
      NEW_MAIN,
    );
    expect(answered).toMatchObject({
      status: "answered",
      updated: false,
      resolution: { action: "answer", by: "person", option: "Postgres" },
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ threadId: NEW_MAIN, createdBy: "user", mode: "queue" });
    expect(sent[0]!.text).toContain("Which database?");
    expect(sent[0]!.text).toContain("Chosen option: Postgres");
    expect(sent[0]!.text).toContain("Postgres, for the team.");
    // A second answer is refused and sends nothing more.
    const again = yield* decide(answered, "answer", { text: "no, SQLite" }).pipe(Effect.flip);
    expect(again.code).toBe("closed");
    expect(sent).toHaveLength(1);
  }),
);

it.effect("keeps the item open when no thread holds the role or the thread cannot be reached", () =>
  Effect.gen(function* () {
    const { store, raise, decide, sent, state } = yield* harness;
    const item = yield* raise("T");
    expect((yield* decide(item, "answer", { text: "yes" }, null).pipe(Effect.flip)).code).toBe(
      "delivery_failed",
    );
    state.unreachable = true;
    expect((yield* decide(item, "answer", { text: "yes" }).pipe(Effect.flip)).code).toBe(
      "delivery_failed",
    );
    expect(yield* store.read(item.id)).toMatchObject({ status: "open", resolution: null });
    // The retry once the thread is back sends one command for that decision and that thread.
    state.unreachable = false;
    yield* decide(item, "answer", { text: "yes" });
    expect(sent.map((message) => message.commandId)).toEqual([`open-item-${item.id}-1-${THREAD}`]);
  }),
);

it.effect("refuses a decision on an item that changed since the person saw it", () =>
  Effect.gen(function* () {
    const { store, raise, decide, sent } = yield* harness;
    const item = yield* raise("Which?", {
      ...brief,
      options: [{ label: "SQLite" }, { label: "Postgres" }],
    });
    // The orchestrator reorders the options before the person submits.
    const changed = yield* store.update(item.id, main(), {
      entry: { options: [{ label: "Postgres", recommended: true }, { label: "SQLite" }] },
    });
    expect(changed.options.map((o) => [o.id, o.label])).toEqual([
      ["o2", "Postgres"],
      ["o1", "SQLite"],
    ]);
    for (const action of ["answer", "approve", "dismiss", "decideLater"] as const) {
      const refused = yield* decide(item, action, { option: "o2", text: "x" }).pipe(Effect.flip);
      expect(refused).toMatchObject({
        code: "stale",
        message: "The item was updated. Review it again.",
      });
    }
    expect(sent).toEqual([]);
    // Seen at the new revision, the same option id still means the same label.
    const answered = yield* decide(changed, "answer", { option: "o2" });
    expect(answered.resolution).toMatchObject({ option: "Postgres" });
    // An option the item no longer offers is never recorded as another one.
    const next = yield* raise("Next", { ...brief, options: [{ label: "A" }] });
    const gone = yield* decide(next, "answer", { option: "o9" }).pipe(Effect.flip);
    expect(gone.code).toBe("stale");
  }),
);

it.effect("approve takes the recommended option, and a reopened item can be decided again", () =>
  Effect.gen(function* () {
    const { raise, decide, sent } = yield* harness;
    const item = yield* raise(
      "Ship it?",
      { ...brief, options: [{ label: "Ship" }, { label: "Hold", recommended: true }] },
      main(),
      "approve",
    );
    const approved = yield* decide(item, "approve");
    expect(approved).toMatchObject({ status: "approved", resolution: { option: "Hold" } });
    const reopened = yield* decide(approved, "reopen");
    expect(reopened.status).toBe("open");
    // A second window still has the original approval and the previous closed view.
    const delayed = yield* decide(item, "approve").pipe(Effect.flip);
    expect(delayed.code).toBe("stale");
    expect(sent).toHaveLength(1);
    const second = yield* decide(reopened, "dismiss");
    expect(second.status).toBe("dismissed");
    const lateReopen = yield* decide(approved, "reopen").pipe(Effect.flip);
    expect(lateReopen.code).toBe("stale");
    expect(sent).toHaveLength(2);
    // Each decision has its own command.
    expect(new Set(sent.map((message) => message.commandId)).size).toBe(2);
    expect(sent[0]!.commandId).toBe(`open-item-${item.id}-1-${THREAD}`);
  }),
);

it.effect(
  "decide later keeps it open; opening it clears the marker; an update brings it back",
  () =>
    Effect.gen(function* () {
      const { store, raise, decide, sent } = yield* harness;
      const item = yield* raise("T", brief, main(), "decide");
      const later = yield* decide(item, "decideLater");
      expect(later).toMatchObject({ status: "decided_later", updated: false });
      expect(sent).toEqual([]);
      const news = yield* store.update(item.id, main(), { entry: { happened: "It got worse." } });
      expect(news).toMatchObject({ status: "open", updated: true });
      const opened = yield* decide(news, "open");
      expect(opened).toMatchObject({ status: "open", updated: false });
      expect(opened.briefing).toHaveLength(2);
    }),
);

it.effect("the orchestrator withdraws its own item but never records the person's answer", () =>
  Effect.gen(function* () {
    const { store, raise, decide, sent } = yield* harness;
    const item = yield* raise("T", brief, main("company-1"));
    const wrong = yield* store
      .act(
        { workspaceId: "personal", id: item.id as never, action: "dismiss", revision: 1 },
        holds(THREAD),
      )
      .pipe(Effect.flip);
    expect(wrong.code).toBe("not_found");
    const withdrawn = yield* store.withdraw(item.id, main("company-1"));
    expect(withdrawn).toMatchObject({ status: "dismissed", resolution: { by: "orchestrator" } });
    expect(sent).toEqual([]);
    expect(
      (yield* store.update(item.id, main("company-1"), { title: "x" }).pipe(Effect.flip)).code,
    ).toBe("closed");
    const answered = yield* raise("U", brief, main("company-1"));
    yield* decide(answered, "answer", { text: "ok" });
    expect((yield* store.withdraw(answered.id, main("company-1")).pipe(Effect.flip)).code).toBe(
      "closed",
    );
  }),
);

it.effect("removes a closed item after 30 days, and leaves an open one", () =>
  Effect.gen(function* () {
    const { store, raise, decide } = yield* harness;
    const closed = yield* raise("closed");
    const open = yield* raise("open");
    yield* decide(closed, "dismiss");
    yield* TestClock.adjust("29 days");
    expect((yield* store.list({ workspace: "personal", show: "all" })).items).toHaveLength(2);
    yield* TestClock.adjust("2 days");
    expect(
      (yield* store.list({ workspace: "personal", show: "all" })).items.map((i) => i.id),
    ).toEqual([open.id]);
    expect(yield* store.read(closed.id)).toBeUndefined();
  }),
);

it.effect(
  "folds the middle of a long briefing, keeping the first entry and the current options",
  () =>
    Effect.gen(function* () {
      const { store, raise } = yield* harness;
      const item = yield* raise("Long", {
        happened: "First report.",
        options: [{ label: "Keep going", recommended: true }],
      });
      for (let n = 1; n <= OPEN_ITEM_ENTRY_CAP + 10; n += 1) {
        yield* TestClock.adjust("1 second");
        yield* store.update(item.id, main(), { entry: { happened: `Update ${n}` } });
      }
      const full = yield* store.get(item.id, main());
      expect(full.briefing.length).toBeLessThan(OPEN_ITEM_ENTRY_CAP);
      expect(full.briefing[0]).toMatchObject({ seq: 1, happened: "First report." });
      expect(full.options.map((o) => o.label)).toEqual(["Keep going"]);
      expect(full.briefing.some((entry) => entry.summarised === true)).toBe(true);
      expect(full.briefing.at(-1)).toMatchObject({
        happened: `Update ${OPEN_ITEM_ENTRY_CAP + 10}`,
      });
      expect((yield* store.list({ workspace: "personal" })).items[0]!.entries).toBe(
        full.briefing.length,
      );
    }),
);
