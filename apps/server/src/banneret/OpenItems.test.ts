import { expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { ProjectId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as TestClock from "effect/testing/TestClock";

import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import {
  ThreadManagementService,
  type ThreadManagementSendInput,
  ThreadManagementThreadNotFoundError,
} from "../orchestration-v2/ThreadManagementService.ts";
import { makeOpenItems } from "./OpenItems.ts";

const THREAD = ThreadId.make("main-thread");
const OTHER = ThreadId.make("other-thread");
const PROJECT = ProjectId.make("project-a");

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
  return { store, sent, state };
});
const brief = { happened: "The build is red.", findings: ["Two tests fail."] };

it.effect("keeps one item whose briefing only grows, with the latest options current", () =>
  Effect.gen(function* () {
    const { store } = yield* harness;
    const created = yield* store.create({
      workspace: "personal",
      thread: THREAD,
      project: null,
      title: "Red build",
      kind: "decide",
      entry: {
        ...brief,
        options: [{ label: "Revert" }, { label: "Fix forward", recommended: true }],
      },
    });
    expect(created).toMatchObject({ status: "open", updated: true, project: null });
    expect(created.options.map((o) => [o.id, o.label, o.recommended])).toEqual([
      ["o1", "Revert", false],
      ["o2", "Fix forward", true],
    ]);
    yield* store.update(created.id, THREAD, { entry: { done: ["Paused the merge queue."] } });
    const third = yield* store.update(created.id, THREAD, {
      entry: { options: [{ label: "Fix forward", recommended: true }] },
    });
    expect(third.briefing.map((entry) => entry.seq)).toEqual([1, 2, 3]);
    expect(third.briefing[0]).toMatchObject(brief);
    expect(third.options.map((o) => o.label)).toEqual(["Fix forward"]);
    expect(yield* store.list({ workspace: "personal", show: "all" })).toHaveLength(1);
  }),
);

it.effect("refuses an empty entry and two recommended options", () =>
  Effect.gen(function* () {
    const { store } = yield* harness;
    const make = (entry: Parameters<typeof store.create>[0]["entry"]) =>
      store
        .create({
          workspace: "personal",
          thread: THREAD,
          project: null,
          title: "T",
          kind: "answer",
          entry,
        })
        .pipe(Effect.flip);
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

it.effect("lists a workspace newest change first and never another workspace's items", () =>
  Effect.gen(function* () {
    const { store } = yield* harness;
    const make = (workspace: string, title: string) =>
      store.create({
        workspace,
        thread: THREAD,
        project: null,
        title,
        kind: "answer",
        entry: brief,
      });
    const first = yield* make("personal", "first");
    yield* make("personal", "second");
    yield* make("company-1", "theirs");
    yield* TestClock.adjust("5 millis");
    yield* store.update(first.id, THREAD, { title: "first, again" });
    expect((yield* store.list({ workspace: "personal" })).map((i) => i.title)).toEqual([
      "first, again",
      "second",
    ]);
    expect((yield* store.list({ workspace: "company-1" })).map((i) => i.title)).toEqual(["theirs"]);
    expect(yield* store.list({ workspace: "company-2" })).toEqual([]);
  }),
);

it.effect("only the thread that raised an item may update or withdraw it", () =>
  Effect.gen(function* () {
    const { store } = yield* harness;
    const item = yield* store.create({
      workspace: "personal",
      thread: THREAD,
      project: PROJECT,
      title: "T",
      kind: "answer",
      entry: brief,
    });
    expect((yield* store.update(item.id, OTHER, { title: "x" }).pipe(Effect.flip)).code).toBe(
      "not_found",
    );
    expect((yield* store.withdraw(item.id, OTHER).pipe(Effect.flip)).code).toBe("not_found");
    expect((yield* store.read(item.id))?.title).toBe("T");
  }),
);

it.effect("delivers an answer to the raising thread as a user message, then closes the item", () =>
  Effect.gen(function* () {
    const { store, sent } = yield* harness;
    const item = yield* store.create({
      workspace: "personal",
      thread: THREAD,
      project: null,
      title: "Which database?",
      kind: "answer",
      entry: { ...brief, options: [{ label: "SQLite" }, { label: "Postgres" }] },
    });
    const answered = yield* store.act({
      workspaceId: "personal",
      id: item.id,
      action: "answer",
      option: "o2",
      text: "Postgres, for the team.",
    });
    expect(answered).toMatchObject({
      status: "answered",
      updated: false,
      resolution: { action: "answer", by: "person", option: "Postgres" },
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      threadId: THREAD,
      projectId: PROJECT,
      createdBy: "user",
      mode: "queue",
    });
    expect(sent[0]!.text).toContain("Which database?");
    expect(sent[0]!.text).toContain("Chosen option: Postgres");
    expect(sent[0]!.text).toContain("Postgres, for the team.");
    // A second answer is refused and sends nothing more.
    const again = yield* store
      .act({ workspaceId: "personal", id: item.id, action: "answer", text: "no, SQLite" })
      .pipe(Effect.flip);
    expect(again.code).toBe("closed");
    expect(sent).toHaveLength(1);
  }),
);

it.effect("approve takes the recommended option, and a reopened item can be answered again", () =>
  Effect.gen(function* () {
    const { store, sent } = yield* harness;
    const item = yield* store.create({
      workspace: "personal",
      thread: THREAD,
      project: null,
      title: "Ship it?",
      kind: "approve",
      entry: { ...brief, options: [{ label: "Ship" }, { label: "Hold", recommended: true }] },
    });
    const approved = yield* store.act({ workspaceId: "personal", id: item.id, action: "approve" });
    expect(approved).toMatchObject({ status: "approved", resolution: { option: "Hold" } });
    yield* store.act({ workspaceId: "personal", id: item.id, action: "reopen" });
    const second = yield* store.act({ workspaceId: "personal", id: item.id, action: "dismiss" });
    expect(second.status).toBe("dismissed");
    expect(sent).toHaveLength(2);
    // Each decision has its own command, and the same decision would send the same one.
    expect(new Set(sent.map((message) => message.commandId)).size).toBe(2);
    expect(sent[0]!.commandId).toBe(`open-item-${item.id}-1`);
  }),
);

it.effect("decide later keeps the item open and clears the marker; an update brings it back", () =>
  Effect.gen(function* () {
    const { store, sent } = yield* harness;
    const item = yield* store.create({
      workspace: "personal",
      thread: THREAD,
      project: null,
      title: "T",
      kind: "decide",
      entry: brief,
    });
    const later = yield* store.act({ workspaceId: "personal", id: item.id, action: "decideLater" });
    expect(later).toMatchObject({ status: "decided_later", updated: false });
    expect(sent).toEqual([]);
    const news = yield* store.update(item.id, THREAD, { entry: { happened: "It got worse." } });
    expect(news).toMatchObject({ status: "open", updated: true });
    const seen = yield* store.act({ workspaceId: "personal", id: item.id, action: "seen" });
    expect(seen).toMatchObject({ status: "open", updated: false });
  }),
);

it.effect("keeps the item open when the orchestrator thread cannot be reached", () =>
  Effect.gen(function* () {
    const { store, sent, state } = yield* harness;
    const item = yield* store.create({
      workspace: "personal",
      thread: THREAD,
      project: null,
      title: "T",
      kind: "answer",
      entry: brief,
    });
    state.unreachable = true;
    const failed = yield* store
      .act({ workspaceId: "personal", id: item.id, action: "answer", text: "yes" })
      .pipe(Effect.flip);
    expect(failed.code).toBe("delivery_failed");
    expect(Option.getOrThrow(Option.fromUndefinedOr(yield* store.read(item.id)))).toMatchObject({
      status: "open",
      resolution: null,
    });
    // The retry once the thread is back sends the same command for the same decision.
    state.unreachable = false;
    yield* store.act({ workspaceId: "personal", id: item.id, action: "answer", text: "yes" });
    expect(sent.map((message) => message.commandId)).toEqual([`open-item-${item.id}-1`]);
  }),
);

it.effect(
  "an item is acted on only from its own workspace, and an orchestrator never answers",
  () =>
    Effect.gen(function* () {
      const { store, sent } = yield* harness;
      const item = yield* store.create({
        workspace: "company-1",
        thread: THREAD,
        project: null,
        title: "T",
        kind: "answer",
        entry: brief,
      });
      const wrong = yield* store
        .act({ workspaceId: "personal", id: item.id, action: "dismiss" })
        .pipe(Effect.flip);
      expect(wrong.code).toBe("not_found");
      // Withdrawing is the orchestrator's own close: it is recorded as such and tells nobody.
      const withdrawn = yield* store.withdraw(item.id, THREAD);
      expect(withdrawn).toMatchObject({ status: "dismissed", resolution: { by: "orchestrator" } });
      expect(sent).toEqual([]);
      expect((yield* store.update(item.id, THREAD, { title: "x" }).pipe(Effect.flip)).code).toBe(
        "closed",
      );
      // A person's answer to a settled item is a person's; withdrawing cannot undo it.
      const answered = yield* store.create({
        workspace: "company-1",
        thread: THREAD,
        project: null,
        title: "U",
        kind: "answer",
        entry: brief,
      });
      yield* store.act({ workspaceId: "company-1", id: answered.id, action: "answer", text: "ok" });
      expect((yield* store.withdraw(answered.id, THREAD).pipe(Effect.flip)).code).toBe("closed");
    }),
);
