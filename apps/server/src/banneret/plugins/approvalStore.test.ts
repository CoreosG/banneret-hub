import { expect, test } from "vite-plus/test";
// @effect-diagnostics nodeBuiltinImport:off - exercise SQLite across closing and reopening a real file.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import * as NodeSqlite from "node:sqlite";
import { destinationKeyParts } from "../linkedRoleApproval.ts";
import { approvalWaitLimitMs, approvalWaitTimeoutMessage } from "../sensitiveCards.ts";
import {
  approvalStore,
  deniedWithoutReason,
  HELD_CALLS_PER_THREAD,
  HeldCallCapReached,
} from "./approvalStore.ts";

const call = {
  threadId: "thread",
  threadTitle: "Builder",
  destination: "tracker",
  sensitive: false,
  turn: "turn",
  source: "banneret",
  name: "banneret_memory_propose",
  args: '{"text":"original"}',
  context: "{}",
  allowAlways: true,
};
test("decisions bind the stored call, and exact repeats in the same turn get the original reason", () => {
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
  expect(store.hold({ ...call, args: "{}" }, "{}", false, true).state).toBe("running");
  const sensitive = store.hold({ ...call, sensitive: true, allowAlways: false });
  const designation = store.hold({
    ...call,
    name: "banneret_orchestrator",
    args: '{"action":"set","projectId":"project"}',
    sensitive: true,
    allowAlways: false,
  });
  db.close();
  using reopened = new NodeSqlite.DatabaseSync(file);
  const recovered = approvalStore(reopened);
  expect(recovered.get(first.id).state).toBe("unknown");
  expect(recovered.get(sensitive.id).state).toBe("pending");
  expect(recovered.get(designation.id).state).toBe("pending");
  expect(recovered.release(designation.id)).toBe(true);
  expect(recovered.get(designation.id).state).toBe("running");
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
  const ruled = store.hold({ ...call, args: '{"text":"later"}' }, '{"text":"later"}', false, true);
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

test("an Auto row runs a call without a card, and a denial needs no reason", () => {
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
  // A call denied before is refused again at once, even on Auto.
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

test("an expired call leaves Needs you and can be dismissed from its thread", () => {
  using db = new NodeSqlite.DatabaseSync(":memory:");
  const store = approvalStore(db);
  const held = store.hold(call);
  expect(held).not.toHaveProperty("expiresAt");
  expect(() => store.decide(held.id, "dismiss", "Ana", "")).toThrow();

  const ended = store.hold({ ...call, name: "ended" });
  store.expire(ended.id);
  expect(store.get(ended.id)).toMatchObject({ state: "expired", reason: "" });

  expect(store.get(held.id)).toMatchObject({ state: "pending", reason: "" });
  expect(store.list().map((row) => row.id)).toEqual([held.id]);
  expect(store.list(call.threadId).map((row) => row.id)).toEqual([held.id, ended.id]);

  expect(store.decide(ended.id, "dismiss", "Ana", "").call.state).toBe("expired");
  expect(store.list(call.threadId).map((row) => row.id)).toEqual([held.id]);
  expect(store.decide(held.id, "once", "Ana", "").won).toBe(true);
});

test("a decision reaching the store at the deadline expires the call without creating a rule", () => {
  using db = new NodeSqlite.DatabaseSync(":memory:");
  let now = 1_000;
  const store = approvalStore(db, undefined, () => now);
  const held = store.hold(call);
  const beforeDeadline = store.hold({ ...call, name: "other" });
  now += approvalWaitLimitMs - 1;
  expect(store.decide(beforeDeadline.id, "once", "Ana", "").call.state).toBe("running");

  now += 1;
  const attempt = store.decide(held.id, "always", "Ana", "");
  expect(attempt).toMatchObject({
    won: false,
    timedOut: true,
    call: { state: "expired", reason: approvalWaitTimeoutMessage, actor: "", decided: 0 },
  });
  expect(store.decide(held.id, "once", "Ana", "")).toMatchObject({
    won: false,
    timedOut: false,
    call: attempt.call,
  });
  expect(store.hold(call, undefined, false, true).state).toBe("pending");
});

test("a Deny covers one call: the same call in a later turn is held again", () => {
  using db = new NodeSqlite.DatabaseSync(":memory:");
  const store = approvalStore(db);
  const denied = store.hold(call);
  store.decide(denied.id, "refuse", "Ana", "Not now");
  expect(store.hold(call)).toMatchObject({ id: denied.id, state: "refused", reason: "Not now" });
  const later = store.hold({ ...call, turn: "next turn" });
  expect(later).toMatchObject({ state: "pending", reason: "" });
  expect(later.id).not.toBe(denied.id);
  expect(store.list().map((row) => row.id)).toEqual([later.id]);
});

test("an always rule runs a call only where the hold says a rule may", () => {
  using db = new NodeSqlite.DatabaseSync(":memory:");
  const store = approvalStore(db);
  store.decide(store.hold(call).id, "always", "Ana", "");
  // A company lock, an unreadable policy, or a turn someone else started: the card shows again.
  const locked = store.hold({ ...call, args: '{"text":"locked"}' }, '{"text":"locked"}');
  expect(locked).toMatchObject({ state: "pending", authorized: "" });
  const ruled = store.hold({ ...call, args: '{"text":"own"}' }, '{"text":"own"}', false, true);
  expect(ruled).toMatchObject({ state: "running", authorized: "rule" });
});

test("records what let a call run, and in which order", () => {
  using db = new NodeSqlite.DatabaseSync(":memory:");
  const store = approvalStore(db);
  const allowed = store.hold({ ...call, args: '{"text":"allowed"}' }, undefined, true);
  expect(allowed).toMatchObject({ state: "running", authorized: "auto", actor: "" });
  const held = store.hold(call);
  expect(held).toMatchObject({ state: "pending", authorized: "", decided: 0 });
  store.decide(held.id, "always", "Ana", "");
  expect(store.get(held.id)).toMatchObject({ authorized: "person", actor: "Ana" });
  expect(store.get(held.id).decided).toBeGreaterThan(allowed.decided);
  const ruled = store.hold({ ...call, args: '{"text":"ruled"}' }, undefined, true, true);
  expect(ruled).toMatchObject({ state: "running", authorized: "rule" });
  expect(ruled.decided).toBeGreaterThan(store.get(held.id).decided);
});

test("opens a store written before calls recorded what let them run", () => {
  using db = new NodeSqlite.DatabaseSync(":memory:");
  db.exec(`CREATE TABLE calls (
    id TEXT PRIMARY KEY, threadId TEXT NOT NULL, turn TEXT NOT NULL, source TEXT NOT NULL,
    threadTitle TEXT NOT NULL,destination TEXT NOT NULL,sensitive INTEGER NOT NULL, name TEXT NOT NULL, args TEXT NOT NULL, context TEXT NOT NULL, hash TEXT NOT NULL,
    allowAlways INTEGER NOT NULL, created INTEGER NOT NULL, state TEXT NOT NULL,
    actor TEXT NOT NULL DEFAULT '', reason TEXT NOT NULL DEFAULT '');
    INSERT INTO calls (id,threadId,turn,source,threadTitle,destination,sensitive,name,args,context,hash,allowAlways,created,state)
    VALUES ('old','thread','turn','banneret','Builder','tracker',0,'post','{}','{}','h',1,unixepoch('subsec')*1000,'pending')`);
  const store = approvalStore(db);
  expect(store.get("old")).toMatchObject({ state: "pending", authorized: "", decided: 0 });
  expect(store.decide("old", "once", "Ana", "").call).toMatchObject({ authorized: "person" });
});

test("a thread holds a bounded number of calls for a person, and a decision makes room", () => {
  using db = new NodeSqlite.DatabaseSync(":memory:");
  const store = approvalStore(db);
  const held = Array.from({ length: HELD_CALLS_PER_THREAD }, (_, n) =>
    store.hold({ ...call, args: JSON.stringify({ n }) }),
  );
  expect(() => store.hold({ ...call, args: '{"n":"over"}' })).toThrow(HeldCallCapReached);
  expect(() => store.hold({ ...call, args: '{"n":"over"}' })).toThrow(/20 calls waiting/);
  // Another thread has its own room, and a call a rule or Auto row runs is not held at all.
  expect(store.hold({ ...call, threadId: "other" }).state).toBe("pending");
  expect(store.hold({ ...call, args: '{"n":"auto"}' }, '{"n":"auto"}', true).state).toBe("running");
  store.decide(held[0]!.id, "refuse", "Ana", "No");
  expect(store.hold({ ...call, args: '{"n":"over"}' }).state).toBe("pending");
});

test("a dismissed call, and every call and rule of an archived or deleted thread, are deleted", () => {
  using db = new NodeSqlite.DatabaseSync(":memory:");
  const store = approvalStore(db);
  const ended = store.hold({ ...call, name: "ended" });
  store.expire(ended.id);
  expect(store.decide(ended.id, "dismiss", "Ana", "").call.id).toBe(ended.id);
  expect(db.prepare("SELECT COUNT(*) AS n FROM calls").get()).toEqual({ n: 0 });
  expect(() => store.get(ended.id)).toThrow();

  const first = store.hold(call);
  store.decide(first.id, "always", "Ana", "");
  store.hold({ ...call, threadId: "kept" });
  expect(store.threads().toSorted()).toEqual(["kept", "thread"]);
  store.deleteThread("thread");
  expect(store.threads()).toEqual(["kept"]);
  expect(db.prepare("SELECT COUNT(*) AS n FROM rules").get()).toEqual({ n: 0 });
});

test.each([
  [
    "orchestrator role",
    {
      name: "banneret_orchestrator",
      args: { action: "set", projectId: "project", replace: "keep" },
    },
  ],
  [
    "cross-workspace grant",
    { name: "cross-workspace.grant", args: { workspaceId: "company", personId: "member" } },
  ],
  ["provider credentials", { name: "provider.auth.logout", args: { instanceId: "provider" } }],
  [
    "linked project deletion",
    {
      name: "t3_project_delete",
      args: { environmentId: "destination", projectId: "other-project" },
      freshApproval: true,
    },
  ],
  ["company channel", { name: "banneret_chat_post", args: { conversation: "channel" } }],
  ["unclassified tool", { name: "future_write", args: {} }],
  [
    "person-only settings",
    { name: "server.banneretSettingsSet", args: { id: "relay", value: "auto" } },
  ],
] as const)("requires a fresh exact card for %s under both Auto and Always", (_category, spec) => {
  using db = new NodeSqlite.DatabaseSync(":memory:");
  const store = approvalStore(db);
  const target = {
    ...call,
    name: spec.name,
    args: JSON.stringify(spec.args),
    ...("freshApproval" in spec ? { freshApproval: spec.freshApproval } : {}),
  };
  db.prepare("INSERT INTO rules VALUES (?,?,?,?,?)").run(
    target.threadId,
    target.source,
    target.name,
    target.destination,
    "Desk",
  );
  for (const auto of [true, false]) {
    const card = store.hold(target, target.args, auto, true);
    expect(card).toMatchObject({
      state: "pending",
      authorized: "",
      allowAlways: false,
      args: target.args,
    });
    expect(() => store.decide(card.id, "always", "Desk", "")).toThrow("needs approval each time");
    expect(store.decide(card.id, "once", "Desk", "").call.authorized).toBe("person");
  }
});

test("an Always decision for one linked environment cannot approve another linked environment", () => {
  using db = new NodeSqlite.DatabaseSync(":memory:");
  const store = approvalStore(db);
  const local = ["project", "workspace", null, null];
  const first = { ...call, destination: JSON.stringify(destinationKeyParts(local, "machine-a")) };
  const second = { ...call, destination: JSON.stringify(destinationKeyParts(local, "machine-b")) };
  store.decide(store.hold(first).id, "always", "Desk", "");
  expect(store.hold(first, first.args, false, true)).toMatchObject({ authorized: "rule" });
  expect(store.hold(second, second.args, false, true)).toMatchObject({
    state: "pending",
    authorized: "",
  });
});

test("releasing an unexpired hold claims it once without recording a person's approval", () => {
  using db = new NodeSqlite.DatabaseSync(":memory:");
  let now = 0;
  const store = approvalStore(db, undefined, () => now);
  const old = store.hold(call);
  now = approvalWaitLimitMs;
  const current = store.hold({ ...call, args: "{}" });
  expect(store.release(old.id)).toBe(false);
  expect(store.release(current.id)).toBe(true);
  expect(store.release(current.id)).toBe(false);
  expect(store.get(current.id)).toMatchObject({ state: "running", authorized: "", actor: "" });
});
