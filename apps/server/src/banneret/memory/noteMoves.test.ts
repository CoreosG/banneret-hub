// @effect-diagnostics nodeBuiltinImport:off - isolated SQLite fixtures.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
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
  const state = { now: 1000 };
  const files = { shared: NodePath.join(dir, "w.sqlite"), own: NodePath.join(dir, "p.sqlite") };
  const shared = <T>(f: (s: NoteStore) => T) => withNotes(files.shared, "app", state.now, f);
  const own = <T>(f: (s: NoteStore) => T) =>
    withNotes(files.own, "", state.now, f, undefined, true, scanMemory, undefined, true);
  const raw = {
    open: (f: (s: NoteStore) => unknown) => Effect.sync(() => shared(f)),
    openPersonal: (f: (s: NoteStore) => unknown) => Effect.sync(() => own(f)),
  };
  /** A queued proposal, as the funnel leaves one, saving into `scope`. */
  const queue = (key: string, scope: Proposal["scope"]) => {
    const write = (s: NoteStore) => {
      s.propose({ key, text: `Rule ${key} is distinct.`, kind: "feedback", scope, source: "chat" });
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
    else shared(write);
  };
  const version = (store: "shared" | "own", key: string) =>
    (store === "own" ? own : shared)((s) => s.list(true, true).find((n) => n.key === key)!.version);
  return { state, shared, own, raw: raw as never, queue, version };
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
    w.shared((s) => s.beginRetarget("a", aVersion, "personal"));
    expect(w.shared((s) => s.list(true, true))).toEqual([]);
    expect(w.own((s) => s.list(true, true))).toEqual([]);
    yield* recoverMoves(w.raw);
    expect(w.own((s) => s.list(true, true).map((n) => n.key))).toEqual(["a"]);
    // Stopped after the write: both stores hold it; the source copy is hidden and then removed.
    w.queue("b", "workspace");
    const bVersion = w.version("shared", "b");
    const moved = w.shared((s) => s.beginRetarget("b", bVersion, "personal"));
    w.own((s) => s.acceptMoved(moved));
    expect(w.shared((s) => s.list(true, true))).toEqual([]);
    yield* recoverMoves(w.raw);
    yield* recoverMoves(w.raw);
    expect(w.shared((s) => s.pendingRetargets())).toEqual([]);
    expect(w.own((s) => s.list(true, true).map((n) => n.key)).toSorted()).toEqual(["a", "b"]);
    expect(w.shared((s) => s.list(false))).toEqual([]);
  }),
);
