// oxlint-disable effecttsgo/node-builtin-import -- temporary SQLite fixtures.
import * as NodeFS from "node:fs";
import { afterEach, expect, it } from "vite-plus/test";
import { newCopySalt } from "./copyCrypto.ts";
import { removeRelayCopy, syncRelayCopy } from "./relayCopy.ts";
import { machine, memoryRelay, tempDir } from "./relayCopy.testkit.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) NodeFS.rmSync(dir, { recursive: true, force: true });
});
const copyKey = { salt: newCopySalt(), key: new Uint8Array(32).fill(3) };

function setup() {
  const dir = tempDir(dirs);
  const relay = memoryRelay();
  return { relay, a: machine(dir, "a", relay.call), b: machine(dir, "b", relay.call) };
}

it("uploads confirmed personal notes only, encrypted, and stays quiet when nothing changed", async () => {
  const { relay, a } = setup();
  a.add("style", "Prefer short answers.");
  a.add("tools", "Use the targeted checks.");
  a.add("tabs", "Indent with two spaces.");
  a.open((s) =>
    s.propose({ scope: "workspace", key: "draft", text: "Unconfirmed", kind: "user", source: "x" }),
  );
  a.open((s) =>
    s.propose({
      scope: "project",
      key: "work",
      text: "Project rule",
      kind: "project",
      source: "x",
    }),
  );
  expect((await syncRelayCopy(a.ctx, copyKey)).issues).toEqual([]);
  expect(relay.notes.size).toBe(3);
  for (const { envelope } of relay.notes.values())
    expect(Buffer.from(envelope.ciphertext, "base64url").toString("latin1")).not.toContain(
      "Prefer",
    );
  relay.requests.length = 0;
  await syncRelayCopy(a.ctx, copyKey);
  expect(relay.requests.every((call) => call.method === "GET" && !("id" in call))).toBe(true);
});

it("previews and restores on another machine, sending differing notes to memory review", async () => {
  const { relay, a, b } = setup();
  a.add("style", "Prefer short answers.");
  a.add("tools", "Use the targeted checks.");
  a.add("shared", "Same on both.");
  await syncRelayCopy(a.ctx, copyKey);
  b.add("tools", "Run the targeted checks before opening the pull request.");
  b.add("shared", "Same on both.");
  b.add("local", "Only here.");
  const before = b.notes();
  const dry = await syncRelayCopy(b.ctx, copyKey, { dryRun: true });
  expect(dry.preview).toEqual({ restore: 1, same: 1, review: 1, upload: 1, unreadable: 0 });
  expect(b.notes()).toEqual(before);

  await syncRelayCopy(b.ctx, copyKey);
  const notes = b.notes();
  expect(notes.find((n) => n.key === "style")).toMatchObject({
    text: "Prefer short answers.",
    trust: "confirmed",
  });
  expect(notes.find((n) => n.key === "tools")).toEqual({
    key: "tools",
    text: "Run the targeted checks before opening the pull request.",
    trust: "proposed",
    alternative: "Use the targeted checks.",
    alternativeSource: "relay",
  });
  expect(relay.notes.size).toBe(4);
});

it("applies remote edits and deletes to unchanged notes and uploads the resolved conflict", async () => {
  const { relay, a, b } = setup();
  a.add("style", "One.");
  a.add("gone", "Delete me.");
  await syncRelayCopy(a.ctx, copyKey);
  await syncRelayCopy(b.ctx, copyKey);
  b.edit("style", "Two.");
  b.remove("gone");
  await syncRelayCopy(b.ctx, copyKey);
  expect(relay.notes.size).toBe(1);
  await syncRelayCopy(a.ctx, copyKey);
  expect(a.notes()).toEqual([
    { key: "gone", text: "Delete me.", trust: "proposed" },
    { key: "style", text: "Two.", trust: "confirmed" },
  ]);

  a.edit("style", "Three on A.");
  b.edit("style", "Three on B.");
  await syncRelayCopy(a.ctx, copyKey);
  const { issues } = await syncRelayCopy(b.ctx, copyKey);
  expect(issues).toEqual(["Review the proposal for style."]);
  expect(b.notes()).toEqual([
    {
      key: "style",
      text: "Three on B.",
      trust: "proposed",
      alternative: "Three on A.",
      alternativeSource: "relay",
    },
  ]);
  b.edit("style", "Three on A.");
  await syncRelayCopy(b.ctx, copyKey);
  await syncRelayCopy(a.ctx, copyKey);
  expect(a.notes()).toMatchObject([
    { key: "gone", trust: "proposed" },
    { key: "style", text: "Three on A.", trust: "confirmed" },
  ]);
});

it("reviews an edit on one machine against a delete on the other", async () => {
  const { a, b } = setup();
  a.add("style", "One.");
  await syncRelayCopy(a.ctx, copyKey);
  await syncRelayCopy(b.ctx, copyKey);
  a.remove("style");
  await syncRelayCopy(a.ctx, copyKey);
  b.edit("style", "Edited.");
  await syncRelayCopy(b.ctx, copyKey);
  expect(b.notes()).toEqual([{ key: "style", text: "Edited.", trust: "proposed" }]);
  expect(b.open((s) => s.list(false)[0]!.why)).toMatch(/another deleted it/);
});

it("reconciles a write whose answer was lost without forking the note", async () => {
  const { relay, a } = setup();
  a.add("style", "One.");
  relay.loseNextAnswer();
  expect((await syncRelayCopy(a.ctx, copyKey)).issues).toEqual([
    "Some notes were not copied. Sync again to retry.",
  ]);
  expect(relay.notes.size).toBe(1);
  relay.requests.length = 0;
  expect((await syncRelayCopy(a.ctx, copyKey)).issues).toEqual([]);
  expect(relay.notes.size).toBe(1);
  expect(relay.requests.some((call) => call.method === "PUT")).toBe(false);
});

it("never imports, deletes or overwrites what a wrong key cannot read", async () => {
  const { relay, a, b } = setup();
  a.add("style", "One.");
  await syncRelayCopy(a.ctx, copyKey);
  const [id, original] = [...relay.notes][0]!;
  b.add("style", "Mine.");
  const wrong = { ...copyKey, key: new Uint8Array(32).fill(9) };
  const result = await syncRelayCopy(b.ctx, wrong, { dryRun: true });
  expect(result.preview).toMatchObject({ restore: 0, same: 0, review: 0, unreadable: 1 });
  await syncRelayCopy(b.ctx, wrong);
  expect(b.notes()).toEqual([{ key: "style", text: "Mine.", trust: "confirmed" }]);
  expect(relay.notes.get(id)).toEqual(original);
});

it("removes every note with a conditional delete", async () => {
  const { relay, a } = setup();
  a.add("one", "One.");
  a.add("two", "Two.");
  a.add("three", "Three.");
  await syncRelayCopy(a.ctx, copyKey);
  expect(await removeRelayCopy(relay.call)).toBe(0);
  expect(relay.notes.size).toBe(0);
  expect(
    relay.requests
      .filter((call) => call.method === "DELETE")
      .every((call) => "revision" in call && call.revision.length === 22),
  ).toBe(true);
});

it("keeps every local note when another machine removes the relay copy", async () => {
  const { relay, a, b } = setup();
  a.add("one", "One.");
  a.add("two", "Two.");
  await syncRelayCopy(a.ctx, copyKey);
  await syncRelayCopy(b.ctx, copyKey);
  await removeRelayCopy(relay.call);
  b.open((s) => s.copy.clear());
  await syncRelayCopy(a.ctx, copyKey);
  const notes = a.notes();
  expect(notes.map((n) => n.key)).toEqual(["one", "two"]);
  expect(notes.every((n) => n.text.length > 0)).toBe(true);
  expect(b.notes().map((n) => n.key)).toEqual(["one", "two"]);
});

it("turns a note that is gone from the relay into a review proposal, never a delete", async () => {
  const { relay, a } = setup();
  a.add("one", "One.");
  await syncRelayCopy(a.ctx, copyKey);
  relay.notes.clear();
  const { issues } = await syncRelayCopy(a.ctx, copyKey);
  expect(issues).toEqual(["Review the proposal for one."]);
  expect(a.notes()).toEqual([{ key: "one", text: "One.", trust: "proposed" }]);
  a.open((s) => {
    const n = s.list(false)[0]!;
    s.review("one", n.version, { kind: "confirm" });
  });
  await syncRelayCopy(a.ctx, copyKey);
  expect(a.notes()).toEqual([{ key: "one", text: "One.", trust: "confirmed" }]);
  expect(relay.notes.size).toBe(1);
});

it("does not propose a deletion when the listing omits a note the relay still holds", async () => {
  const { relay, a } = setup();
  a.add("one", "One.");
  await syncRelayCopy(a.ctx, copyKey);
  const lying = async (request: Parameters<typeof relay.call>[0]) => {
    const answer = await relay.call(request);
    if (request.method === "GET" && !("id" in request))
      return { ...answer, body: { items: [], nextCursor: null } };
    return answer;
  };
  const { issues } = await syncRelayCopy({ ...a.ctx, call: lying }, copyKey);
  expect(issues).toEqual([]);
  expect(a.notes()).toEqual([{ key: "one", text: "One.", trust: "confirmed" }]);
});

it("treats a different salt or destination as a fresh copy", async () => {
  const { relay, a } = setup();
  a.add("one", "One.");
  a.open((s) => s.copy.enable("https://relay", "salt-1"));
  await syncRelayCopy(a.ctx, copyKey);
  a.open((s) => s.copy.remember("one", "x", "rev", "digest"));
  a.open((s) => s.copy.enable("https://relay", "salt-2"));
  expect(a.open((s) => s.copy.rows().size)).toBe(0);
  relay.notes.clear();
  await syncRelayCopy(a.ctx, copyKey);
  expect(a.notes()).toEqual([{ key: "one", text: "One.", trust: "confirmed" }]);
  expect(relay.notes.size).toBe(1);
});

it("restores the relay note's provider and path limits after review", async () => {
  const { a, b } = setup();
  a.open((s) => {
    s.propose({
      scope: "workspace",
      key: "build",
      text: "Use the web build",
      source: "person",
      kind: "feedback",
      providers: ["codex"],
      pathGlobs: ["apps/web/**"],
    });
    s.review("build", s.list(true)[0]!.version, { kind: "confirm" });
  });
  b.add("build", "Use the local build");
  await syncRelayCopy(a.ctx, copyKey);
  await syncRelayCopy(b.ctx, copyKey);
  expect(b.notes()[0]?.alternative).toBe("Use the web build");
  b.edit("build", "Use the web build");
  expect(b.open((s) => s.scopeFor("build"))).toEqual({
    providers: ["codex"],
    pathGlobs: ["apps/web/**"],
  });
});
