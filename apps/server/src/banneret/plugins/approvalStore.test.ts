import { expect, test } from "vite-plus/test";
// @effect-diagnostics nodeBuiltinImport:off - exercise SQLite across closing and reopening a real file.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import * as NodeSqlite from "node:sqlite";
import {
  approvalStore,
  deniedWithoutReason,
  expiredByAgeMessage,
  heldCallLifetimeMs,
} from "./approvalStore.ts";

const call = {
  threadId: "thread",
  threadTitle: "Builder",
  destination: "tracker",
  sensitive: false,
  turn: "turn",
  source: "banneret",
  name: "post",
  args: '{"text":"original"}',
  context: "{}",
  allowAlways: true,
};
test("decisions bind the stored call, and exact refused repeats get the original reason", () => {
  using db = new NodeSqlite.DatabaseSync(":memory:");
  const store = approvalStore(db);
  const first = store.hold(call);
  store.decide(first.id, "refuse", "Ana", "Wrong recipient");
  expect(store.hold({ ...call, args: '{ "text": "original" }' })).toMatchObject({
    id: first.id,
    reason: "Wrong recipient",
  });
  const changed = store.hold({ ...call, args: '{"text":"new"}' });
  expect(changed.state).toBe("pending");
  expect(store.decide(changed.id, "once", "Leo", "").call.args).toBe('{"text":"new"}');
  expect(store.decide(changed.id, "refuse", "Ana", "Stop").call.actor).toBe("Leo");
  const recovered = approvalStore(db);
  expect(recovered.get(changed.id).state).toBe("unknown");
});
test("pending survives restart and a destructive call cannot create or use an always rule", () => {
  using dir = NodeFS.mkdtempDisposableSync(NodePath.join(NodeOS.tmpdir(), "call-approvals-"));
  const file = NodePath.join(dir.path, "calls.sqlite");
  const db = new NodeSqlite.DatabaseSync(file);
  const store = approvalStore(db);
  const first = store.hold(call);
  store.decide(first.id, "always", "Ana", "");
  expect(store.hold({ ...call, args: "{}" }).state).toBe("running");
  const sensitive = store.hold({ ...call, sensitive: true, allowAlways: false });
  db.close();
  using reopened = new NodeSqlite.DatabaseSync(file);
  const recovered = approvalStore(reopened);
  expect(recovered.get(first.id).state).toBe("unknown");
  expect(recovered.get(sensitive.id).state).toBe("pending");
  expect(() => recovered.decide(sensitive.id, "always", "Ana", "")).toThrow();
});

test("masks approval fields on storage and when serving existing SQLite rows", () => {
  using db = new NodeSqlite.DatabaseSync(":memory:");
  const token = ["gh", "p_", "Z".repeat(36)].join("");
  const raw = {
    ...call,
    threadTitle: token,
    args: JSON.stringify({ text: token }),
    context: JSON.stringify({ value: token }),
  };
  const store = approvalStore(db);
  const stored = store.hold(raw);
  const onDisk = db
    .prepare("SELECT args, context, threadTitle FROM calls WHERE id=?")
    .get(stored.id);
  db.prepare("UPDATE calls SET args=?, context=?, threadTitle=? WHERE id=?").run(
    raw.args,
    raw.context,
    raw.threadTitle,
    stored.id,
  );
  const reopened = approvalStore(db);
  expect(
    JSON.stringify({ one: reopened.get(stored.id), all: reopened.list(call.threadId) }),
  ).not.toContain(token);
  expect(onDisk).toEqual({
    args: '{"text":"[redacted]"}',
    context: "null",
    threadTitle: "[redacted]",
  });
});

test("masks decision and completion text on write and when reading existing rows", () => {
  using db = new NodeSqlite.DatabaseSync(":memory:");
  const token = ["gh", "p_", "Z".repeat(36)].join("");
  const store = approvalStore(db);
  const refused = store.hold({ ...call, destination: token });
  store.decide(refused.id, "refuse", token, `refused ${token}`);
  const readDisk = (id: string) =>
    db.prepare("SELECT destination, actor, reason FROM calls WHERE id=?").get(id);
  expect(readDisk(refused.id)).toEqual({
    destination: "[redacted]",
    actor: "[redacted]",
    reason: "refused [redacted]",
  });

  const finished = store.hold(call);
  store.decide(finished.id, "once", "Ana", "");
  store.finish(finished.id, "failed", `failed ${token}`);
  expect(readDisk(finished.id)?.reason).toBe("failed [redacted]");
  db.prepare("ALTER TABLE calls ADD COLUMN note TEXT").run();
  db.prepare("UPDATE calls SET actor=?, reason=?, note=? WHERE id=?").run(
    token,
    token,
    token,
    finished.id,
  );
  expect(store.get(finished.id)).toMatchObject({
    actor: "[redacted]",
    reason: "[redacted]",
    note: "[redacted]",
  });
});

test("a call an always rule ran has no actor and no card; decided and waiting calls keep theirs", () => {
  using db = new NodeSqlite.DatabaseSync(":memory:");
  const store = approvalStore(db);
  const first = store.hold(call);
  store.decide(first.id, "always", "Desk", "");
  store.finish(first.id, "failed");
  const ruled = store.hold({ ...call, args: '{"text":"later"}' });
  expect(ruled).toMatchObject({ state: "running", actor: "" });
  store.finish(ruled.id, "failed", "Refused by the server.");
  const waiting = store.hold({ ...call, name: "other" });
  const blank = store.hold({ ...call, name: "blank" });
  expect(store.decide(blank.id, "once", " ", "").call.actor).toBe("Unknown client");
  expect(store.list(call.threadId).map((row) => [row.id, row.state, row.actor])).toEqual(
    expect.arrayContaining([
      [first.id, "failed", "Desk"],
      [waiting.id, "pending", ""],
      [blank.id, "running", "Unknown client"],
    ]),
  );
  expect(store.list(call.threadId)).toHaveLength(3);
});

test("Workspace & relay Allow runs a call without a card, and a denial needs no reason", () => {
  using db = new NodeSqlite.DatabaseSync(":memory:");
  const store = approvalStore(db);
  const allowed = store.hold(call, call.args, true);
  expect(allowed).toMatchObject({ state: "running", actor: "" });
  store.finish(allowed.id, "ran");
  expect(store.list("thread")).toEqual([]);
  const held = store.hold({ ...call, args: '{"text":"held"}' });
  expect(held.state).toBe("pending");
  expect(store.decide(held.id, "refuse", "Ana", "  ").call).toMatchObject({
    state: "refused",
    reason: deniedWithoutReason,
  });
  // A call denied before is refused again at once, even under Allow.
  expect(store.hold({ ...call, args: '{"text":"held"}' }, '{"text":"held"}', true).state).toBe(
    "refused",
  );
});

test("Needs you lists every thread's held calls until each is decided or expires", () => {
  using db = new NodeSqlite.DatabaseSync(":memory:");
  const store = approvalStore(db);
  const token = ["gh", "p_", "Y".repeat(36)].join("");
  const move = store.hold({ ...call, threadId: "a", name: "banneret_thread_move" });
  const masked = store.hold({ ...call, threadId: "b", args: JSON.stringify({ text: token }) });
  const denied = store.hold({ ...call, threadId: "c" });
  const lapsed = store.hold({ ...call, threadId: "d" });
  store.hold({ ...call, threadId: "e" }, call.args, true);
  store.decide(denied.id, "refuse", "Ana", "");
  store.expire(lapsed.id);
  expect(store.list().map((row) => row.id)).toEqual([move.id, masked.id]);
  expect(JSON.stringify(store.list())).not.toContain(token);

  // The first decision wins whichever place made it; the loser gets the saved row back.
  expect(store.decide(move.id, "once", "Needs you", "").won).toBe(true);
  expect(store.decide(move.id, "refuse", "Thread card", "Late").won).toBe(false);
  expect(store.list().map((row) => row.id)).toEqual([masked.id]);
  expect(store.list("a")).toMatchObject([{ id: move.id, state: "running", actor: "Needs you" }]);
});

test("a held call carries its expiry, and one that expires by age waits in Needs you until dismissed", () => {
  using db = new NodeSqlite.DatabaseSync(":memory:");
  const store = approvalStore(db);
  const held = store.hold(call);
  const created = db.prepare("SELECT created FROM calls WHERE id=?").get(held.id)?.created;
  expect(held.expiresAt).toBe(Math.round(Number(created)) + heldCallLifetimeMs);
  expect(store.list()[0]?.expiresAt).toBe(held.expiresAt);
  expect(() => store.decide(held.id, "dismiss", "Ana", "")).toThrow();

  // A turn that ended is not an age expiry, so it never waits in Needs you.
  const ended = store.hold({ ...call, name: "ended" });
  store.expire(ended.id);
  expect(store.get(ended.id)).toMatchObject({ state: "expired", reason: "" });

  db.prepare("UPDATE calls SET created=created-? WHERE id=?").run(heldCallLifetimeMs, held.id);
  expect(store.get(held.id)).toMatchObject({ state: "expired", reason: expiredByAgeMessage });
  expect(store.pending()).toEqual([]);
  expect(store.list().map((row) => row.id)).toEqual([held.id]);
  expect(store.list(call.threadId).map((row) => row.id)).toEqual([held.id, ended.id]);

  expect(store.decide(held.id, "dismiss", "Ana", "").call.state).toBe("expired");
  expect(store.list()).toEqual([]);
  expect(store.list(call.threadId).map((row) => row.id)).toEqual([ended.id]);
  store.decide(ended.id, "dismiss", "Ana", "");
  expect(store.list(call.threadId)).toEqual([]);
});
