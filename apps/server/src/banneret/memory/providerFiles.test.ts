// oxlint-disable effecttsgo/node-builtin-import -- lists real provider files in a temporary folder.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "@effect/vitest";

import {
  digestOf,
  exactLine,
  providerFiles,
  readProviderFile,
  ruleEntries,
} from "./providerFiles.ts";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import { loadedFiles, reviewHeld, type LoadedFile } from "./providerMatch.ts";
import { providerRules } from "./providerRules.ts";
import { withNotes } from "./store.ts";

const rules = [
  "---",
  "title: not a rule",
  "---",
  "# Testing",
  "",
  "- Run **`vp test`** before you push.",
  "  Only the files you touched.",
  "- Keep pull requests small.",
  "",
  "```sh",
  "- not a rule either",
  "```",
  "@AGENTS.md",
  "",
  "Write in plain language,",
  "without jargon.",
].join("\r\n");

it("splits a file into rules with the line each starts on", () => {
  expect(ruleEntries(rules)).toEqual([
    { line: 6, text: "Run **`vp test`** before you push.\n  Only the files you touched." },
    { line: 8, text: "Keep pull requests small." },
    { line: 15, text: "Write in plain language,\nwithout jargon." },
  ]);
});

it("finds a note a file says word for word, and nothing looser", () => {
  const entries = ruleEntries(rules);
  expect(exactLine("keep pull requests small", entries)).toBe(8);
  expect(exactLine("Run vp test before you push. Only the files you touched.", entries)).toBe(6);
  // Every rule of a longer note has to be there.
  expect(exactLine("- Keep pull requests small.\n- Never force push.", entries)).toBeUndefined();
  expect(exactLine("Do not keep pull requests small.", entries)).toBeUndefined();
});

it("tells what a provider loads at the start from what it reads on demand", async () => {
  const dir = await NodeFSP.realpath(
    await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "provider-files-")),
  );
  try {
    const root = NodePath.join(dir, "repo");
    const claudeHome = NodePath.join(dir, "claude");
    const codexHome = NodePath.join(dir, "codex");
    const memory = NodePath.join(
      claudeHome,
      "projects",
      root.replace(/[^a-zA-Z0-9]/g, "-"),
      "memory",
    );
    for (const folder of [root, memory, NodePath.join(codexHome, "memories")])
      await NodeFSP.mkdir(folder, { recursive: true });
    for (const path of [
      NodePath.join(root, "CLAUDE.md"),
      NodePath.join(root, "AGENTS.md"),
      NodePath.join(root, "AGENTS.override.md"),
      NodePath.join(memory, "MEMORY.md"),
      NodePath.join(memory, "testing.md"),
      NodePath.join(codexHome, "memories", "MEMORY.md"),
      NodePath.join(codexHome, "memories", "memory_summary.md"),
    ])
      await NodeFSP.writeFile(path, "- A rule.\n");
    const found = await providerFiles({ root, claudeHome, codexHome });
    expect(found.map((file) => [file.label, !!file.atStart, file.learned])).toEqual([
      ["CLAUDE.md", true, false],
      // Codex reads the override in place of AGENTS.md.
      ["AGENTS.override.md", true, false],
      ["Claude memory/MEMORY.md", true, true],
      ["Claude memory/testing.md", false, true],
      ["Codex memories/memory_summary.md", true, true],
      ["Codex memories/MEMORY.md", false, true],
    ]);
    expect(await providerFiles({ root: undefined, claudeHome: undefined, codexHome })).toHaveLength(
      2,
    );
    // A blank override shadows project instructions, but falls through at home.
    await NodeFSP.writeFile(NodePath.join(codexHome, "AGENTS.md"), "- A home rule.");
    for (const blank of ["", "  \n"]) {
      for (const folder of [root, codexHome])
        await NodeFSP.writeFile(NodePath.join(folder, "AGENTS.override.md"), blank);
      const instructions = (await providerFiles({ root, claudeHome, codexHome })).filter(
        (file) => file.driver === "codex" && !file.learned,
      );
      expect(instructions.map((file) => NodePath.basename(file.path))).toEqual([
        "AGENTS.override.md",
        "AGENTS.md",
      ]);
      expect(
        (await loadedFiles(instructions, false)).flatMap((file) =>
          file.entries.map((entry) => entry.text),
        ),
      ).toEqual(["A home rule."]);
    }
    for (const content of ["- A different rule.", " ".repeat(65536) + "Rule beyond the limit."]) {
      await NodeFSP.writeFile(NodePath.join(codexHome, "AGENTS.override.md"), content);
      const home = await providerFiles({ root: undefined, claudeHome: undefined, codexHome });
      expect(
        home.filter((file) => !file.learned).map((file) => NodePath.basename(file.path)),
      ).toEqual(["AGENTS.override.md"]);
    }
  } finally {
    await NodeFSP.rm(dir, { force: true, recursive: true });
  }
});

it("cuts a long instruction file only where the provider's profile sets a limit", async () => {
  const dir = await NodeFSP.realpath(
    await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "provider-files-")),
  );
  try {
    const root = NodePath.join(dir, "repo");
    const codexHome = NodePath.join(dir, "codex");
    // About 40 KiB: over Codex's limit for project files. Its personal file has none.
    const long = "- A rule.\n".repeat(4000) + "- The last rule.\n";
    for (const folder of [root, codexHome]) {
      await NodeFSP.mkdir(folder, { recursive: true });
      await NodeFSP.writeFile(NodePath.join(folder, "AGENTS.md"), long);
    }
    const files = await providerFiles({ root, claudeHome: undefined, codexHome });
    const hasLast = (await loadedFiles(files, false)).map(({ file, entries }) => [
      file.where,
      entries.some((entry) => entry.text === "The last rule."),
    ]);
    expect(hasLast).toEqual([
      ["project", false],
      ["home", true],
    ]);
  } finally {
    await NodeFSP.rm(dir, { force: true, recursive: true });
  }
});

// Needs permission to create symlinks (Windows: Developer Mode).
it.skipIf(!symlinksSupported)(
  "reads through a linked project or home folder, but follows no link inside one",
  async () => {
    const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "provider-links-"));
    try {
      const repo = NodePath.join(dir, "repo");
      const dotfiles = NodePath.join(dir, "dotfiles");
      const root = NodePath.join(dir, "linked-repo");
      const claudeHome = NodePath.join(dir, ".claude");
      for (const folder of [repo, dotfiles]) await NodeFSP.mkdir(folder);
      // Junctions need no extra rights on Windows.
      await NodeFSP.symlink(repo, root, "junction");
      await NodeFSP.symlink(dotfiles, claudeHome, "junction");
      await NodeFSP.writeFile(NodePath.join(repo, "CLAUDE.md"), "Use npm test.");
      await NodeFSP.writeFile(NodePath.join(dotfiles, "CLAUDE.md"), "Run npm test.");
      await NodeFSP.writeFile(NodePath.join(dir, "outside.md"), "Never read npm secrets.");
      await NodeFSP.symlink(NodePath.join(dir, "outside.md"), NodePath.join(repo, "AGENTS.md"));

      const found = await providerFiles({ root, claudeHome, codexHome: undefined });
      expect(found.map((file) => file.label)).toEqual(["CLAUDE.md", "~/.claude/CLAUDE.md"]);
      for (const file of found) expect(await readProviderFile(file.path)).toBeDefined();
      // Reminders cite the path as it was asked for, which is how a file's owner is told.
      const rules = await providerRules(root, "npm test", dir);
      expect(rules.map((rule) => rule.path).sort()).toEqual([
        NodePath.join(claudeHome, "CLAUDE.md"),
        NodePath.join(root, "CLAUDE.md"),
      ]);
    } finally {
      await NodeFSP.rm(dir, { force: true, recursive: true });
    }
  },
);

const loaded = (content: string): LoadedFile[] => [
  {
    file: {
      driver: "claudeAgent",
      path: "/repo/CLAUDE.md",
      label: "CLAUDE.md",
      where: "project",
      learned: false,
      atStart: { bytes: 65536 },
    },
    digest: digestOf(content),
    entries: ruleEntries(content),
  },
];

it("holds a note back only while the provider's file has it", () => {
  withNotes(":memory:", "project-a", 100, (store) => {
    store.addNote({
      key: "small",
      scope: "workspace",
      text: "Keep PRs small.",
      kind: "feedback",
    });
    const held = (content: string) => reviewHeld(store, "claudeAgent", loaded(content));
    expect([...held("- Keep PRs small.").held]).toEqual(["small"]);

    // Reworded in the file: held only once a memory model has said it is the same rule.
    const reworded = "- Make every pull request a small one.";
    expect(held(reworded)).toMatchObject({ unasked: [{ key: "small" }] });
    store.files.saveMatch("small", digestOf(reworded), digestOf("Keep PRs small."), 1);
    expect([...held(reworded).held]).toEqual(["small"]);
    // The file changed again, so what the model found no longer counts.
    expect(held(reworded + "\n- Another rule.").held.size).toBe(0);

    store.files.setSendAnyway("small", "claudeAgent", true);
    expect(held("- Keep PRs small.").held.size).toBe(0);
    store.files.setSendAnyway("small", "claudeAgent", false);
    expect(held("- Keep PRs small.").held.size).toBe(1);
  });
});

it("keeps a note's link and Send anyway through delete and undo", () => {
  withNotes(":memory:", "project-a", 100, (store) => {
    const link = {
      driver: "claudeAgent",
      path: "/repo/CLAUDE.md",
      label: "CLAUDE.md",
      line: 3,
      hash: digestOf("Keep PRs small."),
      topic: false,
    } as const;
    const note = {
      key: "linked-claude-1",
      text: "Keep PRs small.",
      source: "Claude · CLAUDE.md:3",
      kind: "project",
      scope: "project",
    } as const;
    expect(store.importLinked(note, link, "batch")).toBe(true);
    expect(store.importLinked(note, link, "batch")).toBe(false);
    const version = () => store.list(false)[0]!.version;
    store.review(note.key, version(), { kind: "confirm" });
    store.files.setSendAnyway(note.key, "codex", true);
    store.trashNote(note.key, version(), "undo-1");
    expect(store.files.links()).toEqual([]);
    store.undoTrash("undo-1");
    expect(store.files.linkOf(note.key)).toMatchObject(link);
    expect(store.files.sendAnyway(note.key)).toEqual(["codex"]);
    expect(() => store.relink(note.key, "stale", link, "Other words.")).toThrow(/changed/);
  });
});

it("matches only Codex instructions reported at launch and within the shared byte limit", async () => {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "codex-caps-"));
  try {
    const root = NodePath.join(dir, "nested");
    const home = NodePath.join(dir, "home");
    for (const folder of [root, home]) {
      await NodeFSP.mkdir(folder);
      await NodeFSP.writeFile(NodePath.join(folder, "AGENTS.md"), "- First.\n- Second.\n");
    }
    const files = await providerFiles({ root, codexHome: home, claudeHome: undefined });
    const homeFile = files.find((file) => file.where === "home")!.path;
    const project = files.find((file) => file.where === "project")!.path;
    const read = (sources: string[], bytes: number) =>
      loadedFiles(files, false, { sources, bytes });
    expect((await read([homeFile], 0)).map((x) => x.file.where)).toEqual(["home"]);
    const partial = await read([homeFile, project], 10);
    expect(partial.map((x) => x.entries.length)).toEqual([1, 2]);
    const full = await read([homeFile, project], 100);
    expect(full.map((x) => x.entries.length)).toEqual([2, 2]);
    expect(partial[0]!.digest).not.toEqual(full[0]!.digest);
    expect(await read([], 100)).toEqual([]);
    expect(
      (await read([homeFile, NodePath.join(dir, "AGENTS.md"), project], 10)).map(
        (x) => x.file.where,
      ),
    ).toEqual(["home"]);
  } finally {
    await NodeFSP.rm(dir, { recursive: true, force: true });
  }
});
