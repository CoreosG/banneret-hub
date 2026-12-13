// oxlint-disable effecttsgo/node-builtin-import -- isolated SQLite fixtures.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import { afterEach, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { scanMemory } from "./files.ts";
import { recoverMoves, retarget } from "./retarget.ts";
import { undoKeepMs } from "./noteMoves.ts";
import { withNotes, type ChainStep, type NoteStore, type Proposal } from "./store.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) NodeFS.rmSync(dir, { recursive: true, force: true });
});

const chat: ChainStep = { role: "chat", threadId: "chat-1", title: "A chat" };

function world() {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "moves-"));
  dirs.push(dir);
  // `ws` is the workspace the person is in; it has its own store file, Personal is one per machine.
  const state = { now: 1000, ws: "w1" };
  const file = (ws: string) => NodePath.join(dir, `${ws}.sqlite`);
  const files = { own: NodePath.join(dir, "p.sqlite") };
  const shared = <T>(f: (s: NoteStore) => T, ws = state.ws) =>
    withNotes(file(ws), "app", state.now, f);
  const own = <T>(f: (s: NoteStore) => T) =>
    withNotes(files.own, "", state.now, f, undefined, true, scanMemory, undefined, true);
  const raw = {
    open: (f: (s: NoteStore) => unknown) => Effect.sync(() => shared(f)),
    openPersonal: (f: (s: NoteStore) => unknown) => Effect.sync(() => own(f)),
    get storeId() {
      return state.ws;
    },
  };
  /** A queued proposal, as the funnel leaves one, saving into `scope`. */
  const queue = (
    key: string,
    scope: Proposal["scope"],
    extra: Partial<Proposal> = {},
    ws = state.ws,
  ) => {
    const write = (s: NoteStore) => {
      s.propose({
        key,
        text: `Rule ${key} is distinct.`,
        kind: "feedback",
        scope,
        source: "chat",
        ...extra,
      });
      s.queueItem({
        key,
        chain: [chat],
        seen: 1,
        reason: "r",
        kind: "candidate",
        projectId: "app",
      });
    };
    if (scope === "personal") own(write);
    else shared(write, ws);
  };
  const version = (store: "shared" | "own", key: string) =>
    (store === "own" ? own : shared)((s) => s.list(true, true).find((n) => n.key === key)!.version);
  return { state, shared, own, raw: raw as never, queue, version, file };
}

it("writes a note the person made whole or not at all, confirmed and 'added by you'", () => {
  const w = world();
  w.shared((s) =>
    s.addNote({
      key: "note-1",
      scope: "workspace",
      text: "Prefer small patches.",
      kind: "feedback",
    }),
  );
  expect(w.shared((s) => s.list(false).map((n) => [n.key, n.trust, n.source, n.scope]))).toEqual([
    ["note-1", "confirmed", "added by you", "workspace"],
  ]);
  // A note a secret scan refuses leaves nothing behind.
  expect(() =>
    w.shared((s) =>
      s.addNote({
        key: "note-2",
        scope: "workspace",
        text: "-----BEGIN PRIVATE KEY-----",
        kind: "feedback",
      }),
    ),
  ).toThrow();
  expect(w.shared((s) => s.list(false).map((n) => n.key))).toEqual(["note-1"]);
  // A Personal note is written in the Personal store and never the workspace's.
  w.own((s) =>
    s.addNote({ key: "mine", scope: "personal", text: "Answer in plain language.", kind: "user" }),
  );
  expect(w.own((s) => s.list(false).map((n) => [n.key, n.scope, n.kind]))).toEqual([
    ["mine", "personal", "user"],
  ]);
  expect(w.shared((s) => s.list(false).map((n) => n.key))).toEqual(["note-1"]);
});

it("keeps a deleted note five seconds, hides it from every read, and brings it back whole", () => {
  const w = world();
  w.shared((s) => {
    s.addNote({
      key: "note-1",
      scope: "workspace",
      text: "Prefer small patches.",
      kind: "feedback",
    });
    s.review("note-1", s.list(false)[0]!.version, { kind: "pin" });
  });
  const seen = w.shared((s) => s.list(false)[0]!);
  const trashed = w.shared((s) => s.trashNote("note-1", seen.version, "undo-1"));
  expect(trashed.expiresAt).toBe(1000 + undoKeepMs);
  // Gone from the list, the index and search while it waits.
  expect(w.shared((s) => s.list(false))).toEqual([]);
  expect(w.shared((s) => s.index().parts.join(""))).not.toContain("note-1");
  expect(w.shared((s) => s.search("small patches"))).toEqual([]);
  // Undo restores the same note: text, pinned trust and version.
  w.state.now += 2000;
  w.shared((s) => s.undoTrash("undo-1"));
  const back = w.shared((s) => s.list(false)[0]!);
  expect([back.key, back.text, back.trust, back.version]).toEqual([
    seen.key,
    seen.text,
    "pinned",
    seen.version,
  ]);
  // Undo works once.
  expect(() => w.shared((s) => s.undoTrash("undo-1"))).toThrow("ended");
});

it("purges a deleted note when its five seconds pass, and refuses a stale delete", () => {
  const w = world();
  w.shared((s) =>
    s.addNote({
      key: "note-1",
      scope: "workspace",
      text: "Prefer small patches.",
      kind: "feedback",
    }),
  );
  const v = w.shared((s) => s.list(false)[0]!.version);
  expect(() => w.shared((s) => s.trashNote("note-1", "stale", "u0"))).toThrow("changed");
  w.shared((s) => s.trashNote("note-1", v, "u1"));
  w.state.now += undoKeepMs + 1;
  expect(() => w.shared((s) => s.undoTrash("u1"))).toThrow("ended");
  // The kept copy is removed by the next store open, not left in the table.
  expect(w.shared((s) => s.hasTrash("u1"))).toBe(false);
});

it("moves a queued proposal between Project and Workspace as one update that refuses a stale read", () => {
  const w = world();
  w.queue("p1", "workspace");
  const v = w.version("shared", "p1");
  expect(() => w.shared((s) => s.retargetHere("p1", "stale", "project"))).toThrow("changed");
  w.shared((s) => s.retargetHere("p1", v, "project"));
  expect(w.shared((s) => s.list(true, true).map((n) => [n.key, n.scope]))).toEqual([
    ["p1", "project"],
  ]);
  // The version moved with it, so the old read is refused now.
  expect(() => w.shared((s) => s.retargetHere("p1", v, "workspace"))).toThrow("changed");
});

it.effect("moves a proposal to Personal and back, in exactly one place at a time", () =>
  Effect.gen(function* () {
    const w = world();
    w.queue("p1", "workspace");
    yield* retarget(w.raw, { key: "p1", version: w.version("shared", "p1"), scope: "personal" });
    expect(w.shared((s) => s.list(true, true))).toEqual([]);
    expect(w.own((s) => s.list(true, true).map((n) => [n.key, n.scope]))).toEqual([
      ["p1", "personal"],
    ]);
    expect(w.shared((s) => s.pendingRetargets())).toEqual([]);
    yield* retarget(w.raw, { key: "p1", version: w.version("own", "p1"), scope: "project" });
    expect(w.own((s) => s.list(true, true))).toEqual([]);
    expect(w.shared((s) => s.list(true, true).map((n) => [n.key, n.scope]))).toEqual([
      ["p1", "project"],
    ]);
  }),
);

it.effect("finishes a move a restart interrupted, at either step, leaving one copy", () =>
  Effect.gen(function* () {
    const w = world();
    // Stopped after begin: the source copy is hidden and nothing is in the other store yet.
    w.queue("a", "workspace");
    const aVersion = w.version("shared", "a");
    w.shared((s) => s.beginRetarget("a", aVersion, "personal", "personal"));
    expect(w.shared((s) => s.list(true, true))).toEqual([]);
    expect(w.own((s) => s.list(true, true))).toEqual([]);
    yield* recoverMoves(w.raw);
    expect(w.own((s) => s.list(true, true).map((n) => n.key))).toEqual(["a"]);
    // Stopped after the write: both stores hold it; the source copy is hidden and then removed.
    w.queue("b", "workspace");
    const bVersion = w.version("shared", "b");
    const moved = w.shared((s) => s.beginRetarget("b", bVersion, "personal", "personal"));
    w.own((s) => s.acceptMoved(moved, "personal"));
    expect(w.shared((s) => s.list(true, true))).toEqual([]);
    yield* recoverMoves(w.raw);
    yield* recoverMoves(w.raw);
    expect(w.shared((s) => s.pendingRetargets())).toEqual([]);
    expect(w.own((s) => s.list(true, true).map((n) => n.key)).toSorted()).toEqual(["a", "b"]);
    expect(w.shared((s) => s.list(false))).toEqual([]);
  }),
);

it.effect(
  "finishes a move only in the workspace it was begun for, never the one that reads first",
  () =>
    Effect.gen(function* () {
      const w = world();
      // A Personal proposal is changed to Workspace while the person is in w1, then the app stops.
      w.queue("p1", "personal");
      const v = w.version("own", "p1");
      const moved = w.own((s) => s.beginRetarget("p1", v, "workspace", "w1"));
      expect(moved.destination).toBe("w1");
      // Back up in another workspace: recovery leaves the record alone and writes nothing there.
      w.state.ws = "w2";
      yield* recoverMoves(w.raw);
      expect(w.shared((s) => s.list(true, true))).toEqual([]);
      expect(w.own((s) => s.pendingRetargets().map((m) => m.key))).toEqual(["p1"]);
      // A write for another destination is refused outright.
      expect(() => w.shared((s) => s.acceptMoved(moved, "w2"))).toThrow("another workspace");
      // In the right workspace it finishes: one copy, in w1.
      w.state.ws = "w1";
      yield* recoverMoves(w.raw);
      expect(w.own((s) => s.list(true, true))).toEqual([]);
      expect(w.own((s) => s.pendingRetargets())).toEqual([]);
      expect(w.shared((s) => s.list(true, true).map((n) => [n.key, n.scope]))).toEqual([
        ["p1", "workspace"],
      ]);
      w.state.ws = "w2";
      expect(w.shared((s) => s.list(true, true))).toEqual([]);
    }),
);

it.effect("matches a moved proposal by its move id, never by the note key", () =>
  Effect.gen(function* () {
    const w = world();
    // An unrelated note already holds the key in the other store: Change refuses and nothing moves.
    w.queue("p1", "workspace");
    const p1 = w.version("shared", "p1");
    w.own((s) =>
      s.addNote({ key: "p1", scope: "personal", text: "Something else entirely.", kind: "user" }),
    );
    const refused = yield* Effect.flip(
      retarget(w.raw, { key: "p1", version: p1, scope: "personal" }),
    );
    expect(refused).toMatchObject({ message: expect.stringContaining("already has that key") });
    expect(w.shared((s) => s.list(true, true).map((n) => n.key))).toEqual(["p1"]);
    expect(w.own((s) => s.list(false).map((n) => n.text))).toEqual(["Something else entirely."]);
    expect(w.shared((s) => s.pendingRetargets())).toEqual([]);
    // The same collision found by recovery cancels the move, so the proposal is visible again.
    w.queue("q1", "workspace");
    const q1 = w.version("shared", "q1");
    w.shared((s) => s.beginRetarget("q1", q1, "personal", "personal"));
    w.own((s) => s.addNote({ key: "q1", scope: "personal", text: "Unrelated.", kind: "user" }));
    expect(w.shared((s) => s.list(true, true).map((n) => n.key))).toEqual(["p1"]);
    yield* recoverMoves(w.raw);
    expect(w.shared((s) => s.pendingRetargets())).toEqual([]);
    expect(w.shared((s) => s.list(true, true).map((n) => n.key))).toEqual(["p1", "q1"]);
    expect(w.own((s) => s.list(false).find((n) => n.key === "q1")?.text)).toBe("Unrelated.");
  }),
);

it("writes a move once: a repeat after a restart does not bring back a note since confirmed or deleted", () => {
  const w = world();
  w.queue("p1", "workspace");
  const p1 = w.version("shared", "p1");
  const moved = w.shared((s) => s.beginRetarget("p1", p1, "personal", "personal"));
  expect(w.own((s) => s.acceptMoved(moved, "personal"))).toBe("done");
  // The person confirms it in Personal and then deletes it, before the restart finishes the move.
  const seen = w.own((s) => s.list(true, true)[0]!);
  w.own((s) => s.review("p1", seen.version, { kind: "confirm" }));
  const confirmed = w.own((s) => s.list(false)[0]!);
  w.own((s) => s.review("p1", confirmed.version, { kind: "remove" }));
  expect(w.own((s) => s.acceptMoved(moved, "personal"))).toBe("done");
  expect(w.own((s) => s.list(true, true))).toEqual([]);
});

it("refuses to confirm, edit or delete a key that is mid-move, and to begin a second move", () => {
  const w = world();
  w.queue("p1", "workspace");
  const v = w.version("shared", "p1");
  w.shared((s) => s.beginRetarget("p1", v, "personal", "personal"));
  const moving = "being moved";
  expect(() => w.shared((s) => s.review("p1", v, { kind: "confirm" }))).toThrow(moving);
  expect(() => w.shared((s) => s.review("p1", v, { kind: "edit", text: "New." }))).toThrow(moving);
  expect(() => w.shared((s) => s.review("p1", v, { kind: "dismiss" }))).toThrow(moving);
  expect(() => w.shared((s) => s.trashNote("p1", v, "u1"))).toThrow(moving);
  expect(() => w.shared((s) => s.retargetHere("p1", v, "project"))).toThrow(moving);
  expect(() => w.shared((s) => s.beginRetarget("p1", v, "personal", "personal"))).toThrow(moving);
  // Nothing changed: the record is intact and the proposal is still pending.
  expect(w.shared((s) => s.pendingRetargets().map((m) => m.key))).toEqual(["p1"]);
});

it("does not move a proposal about a project file or path to Personal", () => {
  const w = world();
  w.queue("g1", "workspace", { pathGlobs: ["src/**/*.ts"] });
  w.queue("f1", "workspace", { file: "docs/guide.md" });
  w.queue("plain", "workspace");
  expect(w.shared((s) => [s.pointsAtProject("g1"), s.pointsAtProject("f1")])).toEqual([true, true]);
  expect(w.shared((s) => s.pointsAtProject("plain"))).toBe(false);
  for (const key of ["g1", "f1"]) {
    const seen = w.version("shared", key);
    expect(() => w.shared((s) => s.beginRetarget(key, seen, "personal", "personal"))).toThrow(
      "project file or path",
    );
  }
  expect(w.shared((s) => s.pendingRetargets())).toEqual([]);
  // The same proposal can still move between Project and Workspace.
  const g1 = w.version("shared", "g1");
  w.shared((s) => s.retargetHere("g1", g1, "project"));
});

it("opens a store made before funnel.projectId existed and adds the column, empty", () => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "old-"));
  dirs.push(dir);
  const file = NodePath.join(dir, "old.sqlite");
  // A store from before this change: the funnel table has no projectId, and holds a queued item.
  withNotes(file, "app", 1000, (s) => {
    s.propose({
      key: "old",
      text: "An old queued rule.",
      kind: "feedback",
      scope: "project",
      source: "chat",
    });
    s.queueItem({ key: "old", chain: [chat], seen: 2, reason: "kept", kind: "candidate" });
  });
  const old = new NodeSqlite.DatabaseSync(file);
  old.exec("alter table funnel drop column projectId");
  expect(
    old
      .prepare("pragma table_info(funnel)")
      .all()
      .some((row) => row.name === "projectId"),
  ).toBe(false);
  old.close();
  const columns = () =>
    withNotes(file, "app", 1000, () => {
      const db = new NodeSqlite.DatabaseSync(file);
      const names = db
        .prepare("pragma table_info(funnel)")
        .all()
        .map((row) => String(row.name));
      db.close();
      return names;
    });
  expect(columns()).toContain("projectId");
  // The old row keeps its data and reads back, with no project; a new item can carry one.
  const info = withNotes(file, "app", 1000, (s) => s.funnelInfo("old"));
  expect([info?.seen, info?.reason, info?.projectId ?? null]).toEqual([2, "kept", null]);
  withNotes(file, "app", 1000, (s) => {
    s.propose({
      key: "new",
      text: "A new rule.",
      kind: "feedback",
      scope: "project",
      source: "chat",
    });
    s.queueItem({
      key: "new",
      chain: [chat],
      seen: 1,
      reason: "r",
      kind: "candidate",
      projectId: "app",
    });
  });
  expect(withNotes(file, "app", 1000, (s) => s.funnelInfo("new")?.projectId)).toBe("app");
  // Opening again finds the column and changes nothing.
  expect(columns().filter((name) => name === "projectId")).toHaveLength(1);
});
