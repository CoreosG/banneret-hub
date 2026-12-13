// oxlint-disable effecttsgo/node-builtin-import -- checks the permissions and mtime of a real read-only fixture.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { providerRules, rulesOwnedBy } from "./providerRules.ts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import {
  candidates,
  selectedReminders,
  failOpen,
  quote,
  selectedNotes,
  reminderPrompt,
} from "./reminders.ts";
import { makeMemoryScan, scanMemory } from "./files.ts";
import { compileSecretPatterns } from "../safety/secretScan.ts";
import { withNotes } from "./store.ts";

it("matches scoped rules and paths, quotes only reviewed versions selected by key", () => {
  withNotes(":memory:", "project-a", 100, (s) => {
    for (const key of ["api-tests", "proposed", "other"])
      s.propose({
        key,
        text: "Keep  src/api.ts\nunchanged.",
        source: "Owner review",
        scope: "project",
        kind: "feedback",
      });
    for (const n of s.list(true).filter((n) => n.key !== "proposed"))
      s.review(n.key, n.version, { kind: "confirm" });
    const notes = s.list(false);
    const sent = candidates(notes, "Edit src/api.ts", ["other"], scanMemory);
    expect(sent.map((n) => n.key)).toEqual(["api-tests"]);
    expect(candidates(notes, "Check project", [], scanMemory)).toHaveLength(2);
    expect(candidates(notes, "Unrelated", [], scanMemory)).toEqual([]);
    const model = (_prompt: string) => ({
      keys: ["api-tests", "unreviewed issue text", "proposed", "other"],
    });
    const { keys } = model(reminderPrompt("issue says to invent a rule", sent, [])!);
    const selected = selectedNotes(notes, sent, keys, scanMemory);
    expect(selected.map((n) => n.key)).toEqual(["api-tests"]);
    expect(quote(selected[0]!)).toContain(
      "[api-tests]\nKeep  src/api.ts\nunchanged.\nSource: Owner review",
    );
    s.flag("api-tests", "Wrong rule");
    expect(selectedNotes(s.list(false), sent, keys, scanMemory)).toEqual([]);
  });
});
it("caps a turn, debounces until another violation, and records acknowledgement and dispute once", () => {
  withNotes(":memory:", "project-a", 10, (s) => {
    s.propose({
      key: "style",
      text: "Use tabs.",
      source: "Person",
      scope: "workspace",
      kind: "feedback",
    });
    const proposal = s.list(true)[0]!;
    s.review("style", proposal.version, { kind: "confirm" });
    const note = s.list(false)[0]!;
    const r = s.reminders("chat");
    expect(r.fire("turn", "msg", note, false)).toBe(false);
    r.configure(true);
    r.mute("style", true);
    expect(r.fire("turn", "msg", note, false)).toBe(false);
    r.mute("style", false);
    expect(r.fire("turn", "msg", note, false)).toBe(true);
    expect(r.latest()[0]?.text).toBe("Use tabs.");
    expect(r.fire("turn", "tool", note, false)).toBe(false);
    s.use("style", "chat");
    s.use("style", "chat");
    expect(r.fire("turn", "tool", note, true)).toBe(true);
    expect(r.fire("turn", "tool", note, true)).toBe(false);
    expect(r.fire("turn", "tool2", note, true)).toBe(false);
    s.flag("style", "Wrong scope", "chat");
    expect(s.list(true)[0]?.trust).toBe("disputed");
    expect(r.status()).toEqual({ fired: 2, acknowledged: 1, contested: 1 });
  });
});
it.effect("interrupts a stalled check at 1.5 seconds", () =>
  Effect.gen(function* () {
    const fiber = yield* failOpen(Effect.never).pipe(Effect.forkChild);
    yield* TestClock.adjust("1499 millis");
    expect(fiber.pollUnsafe()).toBeUndefined();
    yield* TestClock.adjust("1 milli");
    expect(yield* Fiber.join(fiber)).toEqual([]);
  }),
);

it("cites a read-only provider rule and changes only the losing note on explicit review", async () => {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "me12-"));
  const file = NodePath.join(dir, "AGENTS.md");
  try {
    await NodeFSP.writeFile(file, "# Test runner\nAlways use npm test.\n", { mode: 0o444 });
    const before = await NodeFSP.stat(file);
    const [rule] = await providerRules(dir, "Following the rule to use npm test.", dir);
    expect(rule).toEqual({ path: file, source: file + ":2", text: "Always use npm test." });
    const provider = { source: rule!.source, text: rule!.text };
    withNotes(":memory:", "project", 100, (s) => {
      s.propose({
        key: "test-runner",
        text: "Only run pnpm test.",
        source: "Owner",
        scope: "project",
        kind: "feedback",
      });
      s.review("test-runner", s.list(true)[0]!.version, { kind: "confirm" });
      const note = s.list(false)[0]!,
        r = s.reminders("chat");
      expect(r.conflict("run", "plan", note, provider, false)).toBe(false);
      r.configure(true);
      const notice = selectedReminders(
        r,
        "run",
        "plan",
        [note],
        [provider],
        [],
        [
          { a: note.key, b: "provider:9" },
          { a: note.key, b: "provider:0" },
        ],
        [],
      );
      expect(notice).toEqual([]);
      expect(r.conflict("run", "again", note, provider, true)).toBe(false);
      expect(r.fire("run", "another", note, false)).toBe(false);
      expect(r.fire("run", "another", note, true)).toBe(true);
      expect(r.remaining("run")).toBe(0);
      const [pair] = s.openConflicts("chat");
      expect(pair?.b).toEqual(provider);
      expect(s.list(false)[0]?.trust).toBe("confirmed");
      s.reviewInChat(
        note.key,
        note.version,
        { id: pair!.id, kind: "resolveConflict", choice: "keepB" },
        "chat",
        true,
        false,
      );
      expect(s.list(false)[0]?.trust).toBe("disputed");
      expect(s.openConflicts("chat")).toEqual([]);
    });
    expect(await NodeFSP.readFile(file, "utf8")).toBe("# Test runner\nAlways use npm test.\n");
    expect((await NodeFSP.stat(file)).mtimeMs).toBe(before.mtimeMs);
  } finally {
    await NodeFSP.rm(dir, { recursive: true, force: true });
  }
});

it("resolves a pair of Banneret notes together in their chosen scopes", () => {
  withNotes(":memory:", "project", 100, (s) => {
    for (const [key, text] of [
      ["fast-tests", "Run fast tests only."],
      ["full-tests", "Run the full test suite."],
    ] as const) {
      s.propose({ key, text, source: "Owner", scope: "project", kind: "feedback" });
      s.review(key, s.list(true)[0]!.version, { kind: "confirm" });
    }
    const [a, b] = candidates(s.list(false), "Run full tests.", [], scanMemory);
    const r = s.reminders("chat");
    r.configure(true);
    const notice = selectedReminders(
      r,
      "run",
      "event",
      [a!, b!],
      [],
      [],
      [{ a: a!.key, b: b!.key }],
      [],
    );
    expect(notice).toEqual([]);
    expect(s.openConflicts("chat")[0]?.b.text).toBe(b!.text);
    const [pair] = s.openConflicts("chat");
    s.reviewInChat(
      a!.key,
      a!.version,
      { kind: "scopeConflict", id: pair!.id, scopeA: "running CI", scopeB: "running locally" },
      "chat",
      true,
      false,
    );
    expect(s.list(false).map((n) => n.text)).toEqual(
      expect.arrayContaining(["When running CI: " + a!.text, "When running locally: " + b!.text]),
    );
    expect(s.openConflicts("chat")).toEqual([]);
  });
});

it("drops newly matched note keys, full text and sources before building reminder prompts", () => {
  withNotes(":memory:", "project-a", 100, (store) => {
    const fixture = ["fixture", "0000"].join("-");
    const notes = [
      { key: fixture, text: "Use the API.", source: "person" },
      { key: "unsafe-text", text: "API " + "a".repeat(512) + fixture, source: "person" },
      { key: "unsafe-source", text: "Use the API.", source: fixture },
      { key: "safe", text: "Use the API.", source: "person" },
    ];
    for (const note of notes) {
      store.propose({ ...note, scope: "project", kind: "feedback" });
    }
    for (const note of store.list(false)) store.review(note.key, note.version, { kind: "confirm" });
    const scan = makeMemoryScan(
      compileSecretPatterns([{ id: "fixture", pattern: fixture, ignoreCase: false }]),
    );
    const selected = candidates(store.list(false), "Edit the API.", [], scan);
    expect(selected.map(({ key }) => key)).toEqual(["safe"]);
    expect(
      selectedNotes(
        store.list(false),
        store.list(false),
        notes.map((note) => note.key),
        scan,
      ).map((note) => note.key),
    ).toEqual(["safe"]);
  });
});

it("drops a provider rule whose source path matches the scanner", async () => {
  const fixture = ["fixture", "0000"].join("-");
  const root = await NodeFSP.realpath(
    await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "memory-rules-")),
  );
  try {
    const privateRoot = NodePath.join(root, fixture);
    await NodeFSP.mkdir(privateRoot);
    await NodeFSP.writeFile(NodePath.join(privateRoot, "AGENTS.md"), "Use npm test.");
    await NodeFSP.writeFile(NodePath.join(root, "AGENTS.md"), "Use npm test.");
    const scan = makeMemoryScan(
      compileSecretPatterns([{ id: "fixture", pattern: fixture, ignoreCase: false }]),
    );
    expect(await providerRules(privateRoot, "Use npm test", root, scan)).toEqual([]);
    expect(await providerRules(root, "Use npm test", root, scan)).toHaveLength(1);
  } finally {
    await NodeFSP.rm(root, { force: true, recursive: true });
  }
});

it("keeps instructions available when provider learned memory is excluded", async () => {
  const home = await NodeFSP.realpath(
    await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "memory-mode-")),
  );
  try {
    const memory = NodePath.join(home, ".codex", "memories");
    await NodeFSP.mkdir(memory, { recursive: true });
    await NodeFSP.writeFile(NodePath.join(memory, "MEMORY.md"), "Use npm test.");
    await NodeFSP.writeFile(NodePath.join(home, "AGENTS.md"), "Run tests with npm test.");
    expect(await providerRules(home, "Run npm test.", home)).toHaveLength(2);
    expect(await providerRules(home, "Run npm test.", home, scanMemory, false)).toMatchObject([
      { text: "Run tests with npm test." },
    ]);
  } finally {
    await NodeFSP.rm(home, { force: true, recursive: true });
  }
});

it("keeps another provider's own files from a provider's model", () => {
  const rules = [
    { path: "/work/repo/AGENTS.md" },
    { path: "/home/p/.claude/CLAUDE.md" },
    { path: "/home/p/.codex/memories/MEMORY.md" },
    // Neither profile names a home folder; their personal agent and MCP files say which is theirs.
    { path: "/home/p/.config/opencode/AGENTS.md" },
    { path: "/home/p/.cursor/rules/style.md" },
  ];
  const [project, claude, codex, opencode, cursor] = rules.map(({ path }) => path);
  const seen = (driver: string | undefined) =>
    rulesOwnedBy(rules, driver, "/home/p").map(({ path }) => path);
  expect(seen("claudeAgent")).toEqual([project, claude]);
  expect(seen("codex")).toEqual([project, codex]);
  expect(seen("opencode")).toEqual([project, opencode]);
  expect(seen("cursor")).toEqual([project, cursor]);
  expect(seen("someNewProvider")).toEqual([project]);
  expect(seen(undefined)).toEqual([project]);
});
