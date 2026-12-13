// oxlint-disable effecttsgo/node-builtin-import -- lists real provider files in a temporary folder.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { builtInProfileData } from "../../../../../packages/banneret-plugin-kit/src/providerProfile/builtIn.ts";
import { providerFiles } from "./providerFiles.ts";
import { providerRules } from "./providerRules.ts";

// A copy of the profiles that a test may take a fact out of.
vi.mock(
  "../../../../../packages/banneret-plugin-kit/src/providerProfile/builtIn.ts",
  async (importOriginal) => {
    const actual = await importOriginal<object & { builtInProfileData: unknown }>();
    return { ...actual, builtInProfileData: structuredClone(actual.builtInProfileData) };
  },
);

const claude = builtInProfileData.find(({ id }) => id === "claudeAgent")!;
const shipped = structuredClone(claude.memory);
const roots: string[] = [];
afterEach(async () => {
  claude.memory = structuredClone(shipped);
  for (const root of roots.splice(0)) await NodeFSP.rm(root, { recursive: true, force: true });
});

async function folder() {
  const dir = await NodeFSP.realpath(
    await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "provider-layouts-")),
  );
  roots.push(dir);
  const write = async (...paths: string[]) => {
    for (const path of paths) {
      const file = NodePath.join(dir, path);
      await NodeFSP.mkdir(NodePath.dirname(file), { recursive: true });
      await NodeFSP.writeFile(file, "- Slice the pineapple.\n");
    }
  };
  const root = NodePath.join(dir, "repo");
  await NodeFSP.mkdir(root);
  const encoded = root.replace(/[^a-zA-Z0-9]/g, "-");
  const short = (path: string) =>
    NodePath.relative(dir, path).replaceAll(NodePath.sep, "/").replace(encoded, "<project>");
  return { dir, root, encoded, write, short };
}

it("lists Claude's and Codex's instruction and memory files", async () => {
  const f = await folder();
  const memory = `claude-home/projects/${f.encoded}/memory`;
  await f.write(
    "repo/CLAUDE.md",
    "repo/.claude/CLAUDE.md",
    "repo/CLAUDE.local.md",
    "repo/AGENTS.md",
    "repo/AGENTS.override.md",
    "claude-home/CLAUDE.md",
    `${memory}/MEMORY.md`,
    `${memory}/testing.md`,
    `${memory}/notes.txt`,
    "codex-home/AGENTS.md",
    "codex-home/AGENTS.override.md",
    "codex-home/memories/memory_summary.md",
    "codex-home/memories/MEMORY.md",
    "codex-home/memories/other.md",
    "codex-account/memories/memory_summary.md",
  );
  const input = {
    root: f.root,
    claudeHome: NodePath.join(f.dir, "claude-home"),
    codexHome: NodePath.join(f.dir, "codex-home"),
  };
  const list = async (codexMemoryHome?: string | null) =>
    (await providerFiles({ ...input, codexMemoryHome })).map((file) =>
      [
        file.driver,
        f.short(file.path),
        file.label,
        file.where,
        file.learned ? "learned" : "instructions",
        file.atStart ? `${file.atStart.bytes}/${file.atStart.lines ?? "-"}` : "on demand",
        file.topic ? "topic" : "rules",
      ].join(" | "),
    );

  expect(await list()).toMatchInlineSnapshot(`
    [
      "claudeAgent | repo/CLAUDE.md | CLAUDE.md | project | instructions | 65536/- | rules",
      "claudeAgent | repo/.claude/CLAUDE.md | .claude/CLAUDE.md | project | instructions | 65536/- | rules",
      "claudeAgent | repo/CLAUDE.local.md | CLAUDE.local.md | project | instructions | 65536/- | rules",
      "codex | repo/AGENTS.override.md | AGENTS.override.md | project | instructions | 32768/- | rules",
      "claudeAgent | claude-home/CLAUDE.md | ~/.claude/CLAUDE.md | home | instructions | 65536/- | rules",
      "claudeAgent | claude-home/projects/<project>/memory/MEMORY.md | Claude memory/MEMORY.md | project | learned | 25000/200 | rules",
      "claudeAgent | claude-home/projects/<project>/memory/testing.md | Claude memory/testing.md | project | learned | on demand | topic",
      "codex | codex-home/AGENTS.override.md | ~/.codex/AGENTS.override.md | home | instructions | 65536/- | rules",
      "codex | codex-home/memories/memory_summary.md | Codex memories/memory_summary.md | home | learned | 20000/- | rules",
      "codex | codex-home/memories/MEMORY.md | Codex memories/MEMORY.md | home | learned | on demand | rules",
    ]
  `);
  const learnedCodex = async (home: string | null) =>
    (await list(home)).filter((line) => line.startsWith("codex") && line.includes("| learned"));
  // Another account's memories are read from its own home, and none when that cannot be told.
  expect(await learnedCodex(NodePath.join(f.dir, "codex-account"))).toMatchInlineSnapshot(`
    [
      "codex | codex-account/memories/memory_summary.md | Codex memories/memory_summary.md | home | learned | 20000/- | rules",
    ]
  `);
  expect(await learnedCodex(null)).toEqual([]);
});

it("reads learned memory for reminders from the files Claude and Codex keep", async () => {
  const f = await folder();
  const memory = `home/.claude/projects/${f.encoded}/memory`;
  await f.write(
    "repo/AGENTS.md",
    `${memory}/MEMORY.md`,
    `${memory}/testing.md`,
    `${memory}/notes.txt`,
    "home/.codex/memories/MEMORY.md",
    "home/.codex/memories/memory_summary.md",
    "home/.codex/memories/other.md",
    "home/.codex/memories_v2/MEMORY.md",
    "home/.codex/memories_v2/other.md",
    "home/.cursor/memory/MEMORY.md",
    "home/.gemini/memory/MEMORY.md",
    "home/.config/opencode/memory/MEMORY.md",
  );
  const read = async (includeLearned: boolean) =>
    (
      await providerRules(
        f.root,
        "pineapple",
        NodePath.join(f.dir, "home"),
        undefined,
        includeLearned,
      )
    )
      .map((rule) => f.short(rule.path))
      .sort();

  expect(await read(true)).toMatchInlineSnapshot(`
    [
      "home/.claude/projects/<project>/memory/MEMORY.md",
      "home/.claude/projects/<project>/memory/testing.md",
      "home/.codex/memories/MEMORY.md",
      "home/.codex/memories_v2/MEMORY.md",
      "repo/AGENTS.md",
    ]
  `);
  expect(await read(false)).toEqual(["repo/AGENTS.md"]);
});

it("lists the memory file of Codex's newer folder, which never holds a note back", async () => {
  const f = await folder();
  await f.write("codex-home/memories_v2/MEMORY.md");
  const files = await providerFiles({
    root: undefined,
    claudeHome: undefined,
    codexHome: NodePath.join(f.dir, "codex-home"),
  });
  expect(files.map((file) => [file.label, file.learned, file.atStart])).toEqual([
    ["Codex memories_v2/MEMORY.md", true, undefined],
  ]);
});

it("skips the learned memory of a provider whose profile does not say where it is", async () => {
  const f = await folder();
  const memory = `home/.claude/projects/${f.encoded}/memory`;
  await f.write("repo/CLAUDE.md", `${memory}/MEMORY.md`, "home/.codex/memories/MEMORY.md");
  claude.memory.location = { unknown: "Not documented." };

  const home = NodePath.join(f.dir, "home");
  const rules = await providerRules(f.root, "pineapple", home);
  expect(rules.map((rule) => f.short(rule.path)).sort()).toEqual([
    "home/.codex/memories/MEMORY.md",
    "repo/CLAUDE.md",
  ]);
  const files = await providerFiles({
    root: f.root,
    claudeHome: NodePath.join(home, ".claude"),
    codexHome: undefined,
  });
  expect(files.map((file) => file.label)).toEqual(["CLAUDE.md"]);
});
