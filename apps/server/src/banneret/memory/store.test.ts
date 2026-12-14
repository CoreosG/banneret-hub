// oxlint-disable effecttsgo/node-builtin-import -- opens and cleans up an isolated SQLite file.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { afterEach, expect, it } from "vite-plus/test";
import { standingRulesLabel, withNotes, type NoteScope, type Proposal } from "./store.ts";
import { maxPointerBytes, readPointer } from "./pointer.ts";
import { makeMemoryScan, scanMemory } from "./files.ts";
import { builtInSecrets } from "../safety/secretScan.ts";

const day = 86400000;
const proposal: Proposal = {
  key: "style",
  text: "Prefer small patches.",
  source: "requested in chat",
  scope: "project",
  kind: "feedback",
};
const dirs: string[] = [];
function fixture() {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "memory-"));
  dirs.push(dir);
  return NodePath.join(dir, "notes.sqlite");
}
afterEach(() => {
  for (const dir of dirs.splice(0)) NodeFS.rmSync(dir, { recursive: true, force: true });
});

it("indexes proposals, counts distinct chats and isolates project reads and writes", () => {
  const file = fixture();
  withNotes(file, "a", 0, (s) => {
    expect(s.propose(proposal).trust).toBe("proposed");
    expect(s.search("small patches")).toHaveLength(1);
    expect(s.use("style", "one").useCount).toBe(1);
    expect(s.use("style", "one").useCount).toBe(1);
    s.use("style", "two");
    expect(s.use("style", "three").trust).toBe("proposed");
  });
  withNotes(file, "b", 1, (s) => {
    expect(s.search("patches")).toEqual([]);
    expect(() => s.flag("style", "wrong")).toThrow();
  });
  const db = new NodeSqlite.DatabaseSync(file);
  db.exec("update notes set confirmedAt=0");
  db.close();
  for (const [days, level] of [
    [29, "confirmed"],
    [30, "trusted"],
    [45, "stale"],
    [90, "archived"],
  ] as const)
    expect(withNotes(file, "a", days * day, (s) => s.read("style").trust)).toBe(level);
  withNotes(file, "a", 90 * day, (s) => {
    expect(s.flag("style", "obsolete").trust).toBe("disputed");
    expect(s.counts()).toEqual({ total: 1, disputed: 1, proposed: 0 });
    expect(s.index().parts.join("\n")).not.toContain("patches");
  });
});
it("keeps complete pinned entries inside the UTF-8 start index budget", () => {
  const file = fixture();
  withNotes(file, "a", 0, (s) => {
    for (let i = 0; i < 100; i++)
      s.propose({ ...proposal, key: "note-" + i, text: "😀".repeat(200) });
  });
  const db = new NodeSqlite.DatabaseSync(file);
  db.exec("update notes set pinned=1,confirmedAt=0");
  db.close();
  withNotes(file, "a", 100 * day, (s) => {
    expect(s.read("note-0").trust).toBe("pinned");
    const index = s.index().parts.join("\n");
    expect(Buffer.byteLength(index)).toBeLessThanOrEqual(6144);
    expect(index).toContain("note-0");
    for (const line of index.split("\n").slice(1)) expect(JSON.parse(line)).toHaveProperty("key");
  });
});

it("includes fresh confirmed rules and counts every eligible note left out", () => {
  withNotes(fixture(), "app", 1, (s) => {
    const add = (key: string, text: string) => {
      s.propose({ ...proposal, key, text });
      const note = s.list(true).find((entry) => entry.key === key)!;
      s.review(key, note.version, { kind: "confirm" });
    };
    add("fresh-rule", "Run the targeted tests after focused edits.");
    for (let i = 0; i < 299; i++) add(`note-${i}`, "界".repeat(300));
    s.propose({ ...proposal, key: "unconfirmed" });
    const { parts, omitted } = s.index();
    const text = parts.join("\n");
    expect(text).toContain("standing rules");
    expect(text).toContain("Run the targeted tests after focused edits.");
    expect(text).not.toContain("unconfirmed");
    expect(omitted).toBe(300 - (text.match(/"key":/g)?.length ?? 0));
    expect(omitted).toBeGreaterThan(0);
    expect(parts.every((part) => Buffer.byteLength(part) <= 4000)).toBe(true);
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(6144);
  });
});

it("delivers a scoped note after the first matching path for the selected provider", () => {
  withNotes(fixture(), "app", 1, (store) => {
    const text =
      proposal.text + " Keep the existing translations.".repeat(20) + " Except for 日本語.";
    store.propose({
      ...proposal,
      text,
      pathGlobs: ["apps/web/**"],
      providers: ["codex"],
      file: "apps/web/rules.md",
    });
    store.review("style", store.list(true)[0]!.version, { kind: "confirm" });
    expect(store.index({ thread: "a", driver: "codex" }).parts.join()).not.toContain(
      "small patches",
    );
    expect(store.pathRules("a", "codex", ["apps/server/api.ts"])).toEqual([]);
    expect(store.pathRules("a", "claudeAgent", ["apps/web/ui.ts"])).toEqual([]);
    expect(store.pathRules("a", "codex", ["apps/web/ui.ts"])).toEqual([{ key: "style", text }]);
    expect(store.pathDeliveredBytes("a")).toBe(0);
    expect(store.markPathRule("a", "style")).toBe(true);
    expect(store.pathDeliveredBytes("a")).toBe(Buffer.byteLength(text));
    expect(store.pathDeliveredBytes("b")).toBe(0);
    expect(store.pathRules("a", "codex", ["apps/web/ui.ts"])).toEqual([]);
    expect(store.pathRules("b", "codex", ["apps/web/ui.ts"])).toHaveLength(1);
    expect(store.exportFiles()[0]!.content).toContain("apps/web/rules.md");
    expect(store.modelNote("style", { thread: "b", driver: "codex" })).toBeUndefined();
    expect(store.modelNote("style", { thread: "a", driver: "claudeAgent" })).toBeUndefined();
    expect(store.search("small patches", { thread: "a", driver: "codex" })).toHaveLength(1);
    expect(store.search("small patches", { thread: "b", driver: "codex" })).toEqual([]);
    expect(store.list(false)[0]).toMatchObject({
      file: "apps/web/rules.md",
      pathGlobs: ["apps/web/**"],
      providers: ["codex"],
    });
  });
});

it("excludes old notes with newly restricted metadata from every model projection", () => {
  const file = fixture();
  const sensitive = "fixture-private-source";
  withNotes(file, "app", 1, (store) => {
    store.propose({ ...proposal, source: sensitive, file: "rules.md" });
    store.review("style", store.list(true)[0]!.version, { kind: "confirm" });
  });
  const scan = makeMemoryScan({
    ...builtInSecrets,
    has: (text) => typeof text === "string" && text.includes(sensitive),
  });
  withNotes(
    file,
    "app",
    2,
    (store) => {
      expect(store.modelNote("style", { thread: "a" })).toBeUndefined();
      expect(store.search("small patches", { thread: "a" })).toEqual([]);
      expect(store.index({ thread: "a" }).parts.join()).not.toContain("small patches");
      expect(store.list(false)[0]).toMatchObject({ source: "[redacted]", file: "rules.md" });
    },
    undefined,
    true,
    scan,
  );
});

it("reads bounded pointer contents inside the project", async () => {
  const tmp = NodePath.dirname(fixture());
  const root = NodePath.join(tmp, "project");
  NodeFS.mkdirSync(root);
  NodeFS.writeFileSync(NodePath.join(root, "memory.md"), "a".repeat(maxPointerBytes + 10));
  NodeFS.writeFileSync(NodePath.join(tmp, "outside.md"), "outside");
  const platform = HostProcess.Platform.defaultValue();
  await expect(readPointer(root, "memory.md", scanMemory, platform)).resolves.toEqual({
    content: "a".repeat(maxPointerBytes),
    truncated: true,
  });
  await expect(readPointer(root, "../outside.md", scanMemory, platform)).rejects.toThrow(
    "inside this project",
  );
});

it("keeps model output pending and checks the reviewing thread", () => {
  withNotes(fixture(), "app", 1, (store) => {
    store.capture("source", [
      { ...proposal, text: "Prefer focused tests.", source: "message-1" },
      { ...proposal, text: "Run the build before shipping.", source: "message-2" },
    ]);
    store.capture("source", [{ ...proposal, text: "Prefer focused tests.", source: "message-3" }]);
    const notes = store.list(true);
    expect(notes.map(({ trust }) => trust)).toEqual(["proposed", "proposed"]);
    expect(store.index().parts.join()).not.toContain("focused tests");
    const batch = notes[0]!.captureBatch!;
    expect(notes[1]!.captureBatch).toBe(batch);
    // Captured proposals queue to the main orchestrator's review, not to the chat they came from.
    expect(() => store.confirmProposals("other", false, false, notes)).toThrow();
    expect(() => store.confirmProposals("source", false, false, notes)).toThrow();
    expect(store.correctionKeys("source").size).toBe(0);
    store.confirmProposals("main", true, true, notes);
    expect(store.index().parts.join()).toContain("Prefer focused tests.");
  });
});

it("shows the main orchestrator captured proposals from every project", () => {
  const file = fixture();
  withNotes(file, "app", 1, (store) =>
    store.capture("source", [{ ...proposal, text: "Prefer focused tests." }]),
  );
  withNotes(file, "other", 2, (store) => {
    expect(store.list(true)).toEqual([]);
    const [note] = store.list(true, true);
    expect(note).toMatchObject({ text: "Prefer focused tests.", trust: "proposed" });
    store.confirmProposals("main", true, true, [note!]);
  });
  withNotes(file, "app", 3, (store) =>
    expect(store.list(false)).toMatchObject([
      { text: "Prefer focused tests.", trust: "confirmed" },
    ]),
  );
});

it("issues a five-second undo receipt for each atomic confirmation", () => {
  const file = fixture();
  const confirm = (now: number) =>
    withNotes(file, "app", now, (store) => {
      const notes = store.list(true);
      return store.confirmProposals("source", true, false, notes);
    });
  withNotes(file, "app", 1, (store) => {
    store.capture("source", [{ ...proposal, text: "Prefer focused tests." }]);
    store.propose({ ...proposal, text: "Build before packaging." });
    store.repo.conflict(proposal.key, {
      ...proposal,
      text: "Test before packaging.",
      providers: ["codex"],
    });
  });
  const first = confirm(10);
  expect(first.expiresAt).toBe(5010);
  withNotes(file, "app", 20, (store) => {
    store.undoProposals("source", first.id);
    expect(store.list(true)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: proposal.key, alternative: "Test before packaging." }),
        expect.objectContaining({ text: "Prefer focused tests." }),
      ]),
    );
    expect(store.index().parts.join()).not.toContain("focused tests");
  });
  const second = confirm(30);
  expect(second.expiresAt).toBe(5030);
  expect(second.id).not.toBe(first.id);
  expect(() =>
    withNotes(file, "app", 40, (store) => store.undoProposals("source", first.id)),
  ).toThrow("undo window ended");
  withNotes(file, "app", 40, (store) => expect(store.list(true)).toHaveLength(0));
  expect(() =>
    withNotes(file, "app", 41, (store) => store.undoProposals("other", second.id)),
  ).toThrow("undo window ended");
  expect(() =>
    withNotes(file, "app", second.expiresAt, (store) => store.undoProposals("source", second.id)),
  ).toThrow("undo window ended");
});

it("rejects a stale mixed proposal group without confirming any of it", () => {
  const file = fixture();
  withNotes(file, "app", 1, (store) => {
    store.propose(proposal);
    store.capture("source", [{ ...proposal, text: "Build before packaging." }]);
  });
  expect(() =>
    withNotes(file, "app", 2, (store) => {
      const [first, second] = store.list(true);
      store.confirmProposals("source", true, false, [first!, { ...second!, version: "stale" }]);
    }),
  ).toThrow("The note changed.");
  withNotes(file, "app", 3, (store) => expect(store.list(true)).toHaveLength(2));
});

it("reviews only the displayed version and updates search across edit, dispute and removal", () => {
  withNotes(fixture(), "a", 10, (s) => {
    s.propose({ ...proposal, why: "Keep changes small" });
    const version = () => s.list(false)[0]!.version;
    const proposed = version();
    expect(s.list(true)[0]?.why).toBe("Keep changes small");
    s.review("style", proposed, { kind: "editConfirm", text: "Use atomic commits" });
    expect(s.search("patches")).toEqual([]);
    expect(s.search("atomic")[0]?.trust).toBe("confirmed");
    expect(s.list(true)).toEqual([]);
    s.flag("style", "Out of date", "chat-a");
    expect(s.list(true)[0]).toMatchObject({ flaggedBy: "chat-a", reason: "Out of date" });
    expect(() => s.review("style", proposed, { kind: "keep" })).toThrow();
    s.review("style", version(), { kind: "keep" });
    expect(s.read("style").trust).toBe("confirmed");
    s.review("style", version(), { kind: "remove" });
    expect(s.search("atomic")).toEqual([]);
    s.propose(proposal);
    s.review("style", version(), { kind: "dismiss" });
    expect(s.list(false)).toEqual([]);
  });
});

it("round trips note files and imports Claude notes and rules as proposals", () => {
  withNotes(fixture(), "project", 123, (s) => {
    s.propose({ ...proposal, text: "First line\n\n## Details\nSecond line\n" });
    const version = s.list(true)[0]!.version;
    s.review(proposal.key, version, { kind: "confirm" });
    const file = s.exportFiles()[0]!;
    expect(file.content).toContain("confirmedAt: 123");
    expect(s.importFile(file.name, file.content, "first")).toMatchObject({ skipped: 1 });
    withNotes(fixture(), "other", 456, (target) => {
      expect(target.importFile(file.name, file.content, "first")).toMatchObject({ proposed: 1 });
      expect(target.read(proposal.key)).toMatchObject({
        text: "First line\n\n## Details\nSecond line\n",
        trust: "proposed",
        confirmedAt: null,
        createdAt: 456,
      });
      expect(
        target.importFile(
          "style.md",
          "---\nname: Review style\ndescription: team style\ntype: feedback\n---\nSmall patches.",
          "second",
        ),
      ).toMatchObject({ proposed: 1 });
      expect(target.importFile("AGENTS.md", "Read the glossary.", "second")).toMatchObject({
        proposed: 1,
      });
      expect(target.importFile("CLAUDE.md", "Detailed rules.\n".repeat(400), "long")).toMatchObject(
        { proposed: 2 },
      );
      const second = target.list(true).filter((n) => n.batch === "second");
      expect(second).toHaveLength(2);
      target.confirmProposals("orchestrator", true, false, second);
      expect(target.list(true).map((n) => n.batch)).not.toContain("second");
      expect(target.read(proposal.key).trust).toBe("proposed");
    });
  });
});

it("stages large learned-memory files as proposals without bypassing the secret scan", () => {
  withNotes(":memory:", "project", 100, (store) => {
    const content = "Use UTC when writing timestamps.\n".repeat(150);
    expect(store.importFile("memory_summary.md", content, "batch")).toMatchObject({
      proposed: 2,
    });
    expect(store.list(true)).toMatchObject([
      { key: "memory-summary-1", trust: "proposed" },
      { key: "memory-summary-2", trust: "proposed" },
    ]);
    expect(
      store.importFile("MEMORY.md", content + "-----BEGIN PRIVATE KEY-----", "private"),
    ).toMatchObject({ proposed: 0, reason: expect.stringMatching(/^Refused:/) });
  });
});

it("refuses secrets on import and propose without storing or echoing them", () => {
  const token = "ghp_" + "a".repeat(36);
  withNotes(fixture(), "project", 1, (s) => {
    expect(() => s.propose({ ...proposal, why: token })).toThrow("token, password or private key");
    expect(s.importFile("rules.md", token, "batch").reason).toMatch(/^Refused:/);
    expect(s.counts().total).toBe(0);
  });
});

it("keeps the confirmed skill active across restart until its owner accepts the revision", () => {
  const file = fixture();
  const text = "---\nname: publish\ndescription: Publish a release.\n---\n";
  withNotes(file, "app", 1, (s) => {
    s.proposeSkill(text + "Check the tag.", "workspace", "First procedure.");
    const [first] = s.list(true);
    s.review(first!.key, first!.version, { kind: "confirm" });
    s.proposeSkill(text + "Verify the tag and checksum.", "workspace", "Include the checksum.");
  });
  withNotes(file, "app", 2, (s) => {
    const [pending] = s.list(true);
    expect(s.list(false).find((n) => n.trust === "confirmed")?.text).toBe(text + "Check the tag.");
    s.review(pending!.key, pending!.version, { kind: "confirm" });
    expect(s.list(false)).toMatchObject([
      { text: text + "Verify the tag and checksum.", trust: "confirmed" },
    ]);
  });
});

it("restores the active skill and competing proposals when undoing a group", () => {
  const file = fixture();
  const skill = (key: string, instruction: string) => ({
    ...proposal,
    key,
    kind: "skill" as const,
    text: "---\nname: publish\ndescription: Publish a release.\n---\n" + instruction,
  });
  const receipt = withNotes(file, "app", 1, (store) => {
    store.propose(skill("original", "Check the tag."));
    store.review("original", store.list(true)[0]!.version, { kind: "confirm" });
    store.propose(skill("first", "Check the checksum."));
    store.propose(skill("second", "Check the release notes."));
    const confirmation = store.confirmProposals("main", true, true, store.list(true));
    expect(store.list(false)).toMatchObject([{ key: "second", trust: "confirmed" }]);
    return confirmation;
  });
  withNotes(file, "app", 2, (store) => {
    store.undoProposals("main", receipt.id);
    expect(store.list(false)).toMatchObject([
      { key: "first", trust: "proposed" },
      { key: "original", trust: "confirmed" },
      { key: "second", trust: "proposed" },
    ]);
  });
});

it("runs a local review on demand and coalesces missed weekly reviews after restart", () => {
  const file = fixture();
  const provider = NodePath.join(NodePath.dirname(file), "CLAUDE.md");
  NodeFS.writeFileSync(provider, "Private provider rule");
  const read = (time: number, scheduled: boolean) =>
    withNotes(file, "app", time, (s) => s.workflow("main").run(s, 2, scheduled));
  expect(read(0, true)).toBeNull();
  expect(read(0, false)?.retries).toBe(2);
  withNotes(file, "app", 0, (s) => s.workflow("main").schedule(true));
  expect(read(day, true)).toBeNull();
  expect(read(day * 14, true)?.pending).toBe(true);
  expect(read(day * 14, true)).toBeNull();
  withNotes(file, "app", day * 14, (s) => {
    expect(s.counts().total).toBe(0);
    expect(s.workflow("main").current()?.pending).toBe(true);
    s.workflow("main").schedule(false);
  });
  expect(read(day * 30, true)).toBeNull();
  expect(NodeFS.readFileSync(provider, "utf8")).toBe("Private provider rule");
});

it("drops historical approval duration and stores a new approval count", () => {
  const file = fixture();
  withNotes(file, "app", 1, (s) => s.workflow("main").run(s, 2, false));
  using db = new NodeSqlite.DatabaseSync(file);
  db.exec(
    "alter table workflow_reports rename column approvals to waiting; update workflow_reports set waiting=86400000",
  );
  withNotes(file, "app", 2, (s) => {
    expect(s.workflow("main").current()).toMatchObject({ retries: 2, approvals: 0 });
    expect(s.workflow("main").run(s, 2, false, 0, 3)).toMatchObject({ approvals: 3 });
  });
  expect(
    db.prepare("select name from pragma_table_info('workflow_reports') where name='waiting'").all(),
  ).toEqual([]);
});

/** One project fact, one personal fact and one standing rule, all confirmed. */
/** A workspace store: one project note and two workspace notes. */
function scopedFixture() {
  const file = fixture();
  withNotes(file, "app", 1, (store) => {
    for (const note of [
      { key: "deploy", text: "Deploy with the staging script.", kind: "project", scope: "project" },
      {
        key: "dotfiles",
        text: "Dotfiles live in the home repo.",
        kind: "reference",
        scope: "workspace",
      },
      { key: "ci", text: "CI runs on the shared runners.", kind: "reference", scope: "workspace" },
    ] as const) {
      store.propose({ ...note, source: "chat" });
      store.review(note.key, store.list(true).find((n) => n.key === note.key)!.version, {
        kind: "confirm",
      });
    }
  });
  return file;
}
/** The Personal store: the person's own standing rules, in a file of its own. */
function personalFixture(text = "Answer in plain language.") {
  const file = fixture();
  withNotes(
    file,
    "",
    1,
    (store) => {
      store.propose({
        key: "plain",
        text,
        kind: "feedback",
        scope: "personal",
        source: "chat",
      });
      store.review("plain", store.list(true)[0]!.version, { kind: "confirm" });
    },
    undefined,
    true,
    scanMemory,
    undefined,
    true,
  );
  return file;
}
const scoped = <T>(
  file: string,
  scope: NoteScope | undefined,
  run: Parameters<typeof withNotes<T>>[3],
) => withNotes(file, "app", 2, run, undefined, true, scanMemory, scope);
const personal = <T>(file: string, agent: boolean, run: Parameters<typeof withNotes<T>>[3]) =>
  withNotes(file, "", 2, run, undefined, true, scanMemory, agent ? {} : undefined, true);

it.each([
  { scope: { project: true }, sees: ["deploy"], hides: ["dotfiles", "ci"] },
  { scope: { workspace: true }, sees: ["dotfiles", "ci"], hides: ["deploy"] },
  { scope: { project: true, workspace: true }, sees: ["deploy", "dotfiles", "ci"], hides: [] },
  { scope: {}, sees: [], hides: ["deploy", "dotfiles", "ci"] },
  { scope: undefined, sees: ["deploy", "dotfiles", "ci"], hides: [] },
] as const)(
  "reads only the layers $scope allows, in the index, search and reads",
  ({ scope, sees, hides }) => {
    const file = scopedFixture();
    scoped(file, scope, (store) => {
      const index = store.index().parts.join("\n");
      for (const key of sees) {
        expect(index).toContain(`"key":"${key}"`);
        expect(store.modelNote(key, {})).toBeDefined();
      }
      for (const key of hides) {
        expect(index).not.toContain(`"key":"${key}"`);
        expect(() => store.read(key)).toThrow("Unknown note.");
      }
      // No standing rules live in a workspace store.
      expect(index).not.toContain(standingRulesLabel);
    });
  },
);

it("lists the Personal store's standing rules in full and keeps them read-only for an agent", () => {
  const file = personalFixture();
  personal(file, true, (store) => {
    const index = store.index().parts.join("\n");
    expect(index).toContain(standingRulesLabel);
    expect(index).toContain('"key":"plain"');
    expect(() => store.flag("plain", "Outdated.", "agent")).toThrow("read-only");
    expect(() => store.use("plain", "chat")).toThrow("read-only");
    expect(store.read("plain").scope).toBe("personal");
  });
  personal(file, false, (store) =>
    expect(store.flag("plain", "Outdated.", "person").trust).toBe("disputed"),
  );
});

it("keeps a standing rule's final exception across UTF-8 parts or leaves the whole rule out", () => {
  const text = "Use the approved translation for " + "語".repeat(1450) + " except in quotations.";
  personal(personalFixture(text), true, (store) => {
    const index = store.index();
    const lines = index.parts
      .join("\n")
      .split("\n")
      .filter((line) => line.startsWith("{"));
    expect(lines.map((line) => JSON.parse(line).text).join("")).toBe(text);
    expect(index.keys).toEqual(["plain"]);
    expect(index.parts.every((part) => Buffer.byteLength(part) <= 4000)).toBe(true);
    expect(index.bytes).toBe(Buffer.byteLength(index.parts.join("\n")));
    expect(store.index({}, index.bytes - 1)).toMatchObject({ keys: [], omitted: 1 });
  });
});

it("delivers only confirmed, undisputed Personal rules as standing rules", () => {
  const file = personalFixture();
  personal(file, false, (store) => {
    store.propose({
      key: "pending-rule",
      text: "Never use tabs anywhere.",
      kind: "feedback",
      scope: "personal",
      source: "chat",
    });
  });
  personal(file, true, (store) => {
    expect(store.index().parts.join("\n")).not.toContain("pending-rule");
    expect(store.liveKeys()).toEqual([{ key: "plain", layer: "personal" }]);
  });
});

it("labels a note by its layer: project, workspace or personal", () => {
  const file = scopedFixture();
  scoped(file, undefined, (store) => {
    expect(store.read("deploy").scope).toBe("project");
    expect(store.read("dotfiles").scope).toBe("workspace");
  });
});

it("writes a repeated correction where its proposal says", () => {
  const file = fixture();
  scoped(file, { workspace: true }, (store) => {
    for (const id of ["m1", "m2"])
      store.correction(
        { thread: "t", id, sentence: "Always run the linter." },
        undefined,
        "workspace",
      );
    expect(store.list(true)).toMatchObject([
      { scope: "workspace", text: "Always run the linter." },
    ]);
  });
});

it("flags a key held in two layers once per thread and honours the person's choice", () => {
  const file = scopedFixture();
  const own = fixture();
  withNotes(
    own,
    "",
    1,
    (store) => {
      store.propose({
        key: "dotfiles",
        text: "Dotfiles are in a private repo.",
        kind: "reference",
        scope: "personal",
        source: "chat",
      });
      store.review("dotfiles", store.list(true)[0]!.version, { kind: "confirm" });
    },
    undefined,
    true,
    scanMemory,
    undefined,
    true,
  );
  const other = personal(own, false, (store) => store.conflictSide("dotfiles"));
  scoped(file, undefined, (store) => {
    const mine = store.conflictSide("dotfiles");
    store.raiseLayerConflict("t", mine, other);
    store.raiseLayerConflict("t", mine, other);
    expect(store.layerConflicts("t")).toHaveLength(1);
    expect(store.layerWinner("dotfiles")).toBeUndefined();
    const card = store.layerConflicts("t")[0]!;
    store.reviewInChat(
      "dotfiles",
      mine.version,
      { kind: "resolveConflict", id: card.id, choice: "keepB" },
      "t",
      false,
      false,
    );
    expect(store.layerWinner("dotfiles")).toBe("personal");
    expect(store.layerConflicts("t")).toHaveLength(0);
  });
});

it("confirms several proposals only when each is a project note, and refuses all before applying any", () => {
  const file = fixture();
  withNotes(file, "app", 1, (store) => {
    for (const [key, scope] of [
      ["p1", "project"],
      ["p2", "project"],
      ["w1", "workspace"],
    ] as const)
      store.propose({
        key,
        text: `Rule ${key} is distinct.`,
        kind: "feedback",
        scope,
        source: "chat",
      });
  });
  const versions = (keys: readonly string[]) =>
    withNotes(file, "app", 2, (store) =>
      keys.map((key) => ({ key, version: store.list(true).find((n) => n.key === key)!.version })),
    );
  const confirm = (keys: readonly string[]) => {
    const seen = versions(keys);
    return withNotes(file, "app", 3, (store) => store.confirmProposals("t", true, true, seen));
  };
  // A workspace proposal in the group refuses the whole group, and the project ones stay pending.
  expect(() => confirm(["p1", "w1"])).toThrow("on its own");
  expect(withNotes(file, "app", 4, (s) => s.list(true).map((n) => [n.key, n.trust]))).toEqual(
    expect.arrayContaining([
      ["p1", "proposed"],
      ["p2", "proposed"],
      ["w1", "proposed"],
    ]),
  );
  // Project notes together are fine, and a workspace one is confirmed on its own.
  expect(confirm(["p1", "p2"]).id).toBeTruthy();
  expect(confirm(["w1"]).id).toBeTruthy();
});
