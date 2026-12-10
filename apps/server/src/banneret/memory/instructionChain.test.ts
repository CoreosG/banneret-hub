// @effect-diagnostics nodeBuiltinImport:off - builds instruction files in a temporary folder.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { instructionChain } from "./instructionChain.ts";

let base = "";
beforeEach(async () => {
  base = await NodeFSP.realpath(
    await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "instruction-chain-")),
  );
  await NodeFSP.mkdir(NodePath.join(base, "repo", ".git"), { recursive: true });
});
afterEach(() => NodeFSP.rm(base, { force: true, recursive: true }));

const write = async (files: Record<string, string>) => {
  for (const [name, text] of Object.entries(files)) {
    const path = NodePath.join(base, name);
    await NodeFSP.mkdir(NodePath.dirname(path), { recursive: true });
    await NodeFSP.writeFile(path, text);
  }
};

const relative = (path: string) => NodePath.relative(base, path).replaceAll("\\", "/");

/** The chain for a chat in `folder`, naming only files this test made. */
async function chain(driver: string, folder = "repo", providerHome?: string) {
  const result = await instructionChain({
    driver,
    startFolder: NodePath.join(base, folder),
    home: NodePath.join(base, "home"),
    providerHome,
    platform: "linux",
    find: "banneret://join",
  });
  const mine = <T extends { path: string }>(items: ReadonlyArray<T>) =>
    items.filter(({ path }) => !relative(path).startsWith(".."));
  return {
    ...result,
    files: mine(result.files).map((file) => ({ ...file, path: relative(file.path) })),
    checks: mine(result.checks).map((check) => ({ ...check, path: relative(check.path) })),
  };
}

const states = (files: ReadonlyArray<{ path: string; state: string }>) =>
  files.map(({ path, state }) => `${path} ${state}`);

describe("Codex, as measured with 0.175.0", () => {
  it("reads the personal file, then project files from the root to the chat's folder", async () => {
    await write({
      "home/.codex/AGENTS.md": "Personal.",
      "repo/AGENTS.md": "Root.",
      "repo/a/AGENTS.override.md": "Override.",
      "repo/a/AGENTS.md": "Hidden.",
      "repo/a/b/AGENTS.md": "Below the chat's folder.",
      "repo/CLAUDE.md": "Another provider's.",
    });
    const { files, unknownLevels } = await chain("codex", "repo/a");
    expect(states(files)).toEqual([
      "home/.codex/AGENTS.md loaded",
      "repo/AGENTS.md loaded",
      "repo/a/AGENTS.override.md loaded",
      "repo/CLAUDE.md notLoaded",
      "repo/a/AGENTS.md notLoaded",
    ]);
    expect(files.at(-1)?.detail).toBe("AGENTS.override.md is read instead.");
    expect(unknownLevels).toEqual(["managed"]);
  });

  it("lets an empty override hide a project's AGENTS.md but not the personal one", async () => {
    await write({
      "home/.codex/AGENTS.override.md": " \n",
      "home/.codex/AGENTS.md": "Personal.",
      "repo/AGENTS.override.md": " \n",
      "repo/AGENTS.md": "Hidden.",
    });
    expect(states((await chain("codex")).files)).toEqual([
      "home/.codex/AGENTS.md loaded",
      "repo/AGENTS.override.md empty",
      "home/.codex/AGENTS.override.md notLoaded",
      "repo/AGENTS.md notLoaded",
    ]);
  });

  it("shares one budget between project files and leaves the personal file whole", async () => {
    await write({
      "home/.codex/AGENTS.md": "p".repeat(100_000),
      "repo/AGENTS.md": "a".repeat(20_000),
      "repo/a/AGENTS.md": "b".repeat(20_000),
      "repo/a/b/AGENTS.md": "Left out.",
    });
    const { files, checks } = await chain("codex", "repo/a/b");
    expect(states(files)).toEqual([
      "home/.codex/AGENTS.md loaded",
      "repo/AGENTS.md loaded",
      "repo/a/AGENTS.md cut",
      "repo/a/b/AGENTS.md skipped",
    ]);
    expect(files[2]).toMatchObject({ bytes: 20_000, loadedBytes: 12_768 });
    expect(checks.map(({ kind, path }) => `${kind} ${path}`)).toEqual([
      "overLimit repo/a/AGENTS.md",
      "overLimit repo/a/b/AGENTS.md",
    ]);
  });

  it("does not follow an @ line, and says it is for some providers only", async () => {
    await write({
      "repo/AGENTS.md": "Rules.\n@extra.md\nSee ~/.claude/rules for more.\n",
      "repo/extra.md": "Never read.",
    });
    const { files, checks } = await chain("codex");
    expect(states(files)).toEqual(["repo/AGENTS.md loaded"]);
    expect(checks).toEqual([
      {
        kind: "providerOnlyText",
        path: "repo/AGENTS.md",
        line: 2,
        detail: "An @ import, which only some providers follow.",
      },
      {
        kind: "providerOnlyText",
        path: "repo/AGENTS.md",
        line: 3,
        detail: "Names Claude Code's own folder.",
      },
    ]);
  });
});

describe("Claude Code", () => {
  it("follows imports and lists rule files after their level's files", async () => {
    await write({
      "home/.claude/CLAUDE.md": "Personal. `@not-an-import.md`",
      "home/.claude/not-an-import.md": "In a code span.",
      "home/.claude/rules/style.md": "Short sentences.",
      "repo/CLAUDE.md": "@AGENTS.md\n",
      "repo/AGENTS.md": "Shared. Read banneret://join first.",
      "repo/.claude/rules/api.md": "---\npaths:\n  - api/**\n---\nUse the client.",
    });
    const { files, checks, found } = await chain("claudeAgent");
    expect(states(files)).toEqual([
      "home/.claude/CLAUDE.md loaded",
      "home/.claude/rules/style.md loaded",
      "repo/CLAUDE.md loaded",
      "repo/AGENTS.md loaded",
      "repo/.claude/rules/api.md onDemand",
    ]);
    expect(relative(files[3]!.importedBy!)).toBe("repo/CLAUDE.md");
    expect(checks).toEqual([]);
    expect(found).toBe(true);
  });

  it("says when CLAUDE.md and AGENTS.md differ", async () => {
    await write({ "repo/CLAUDE.md": "Use tabs.", "repo/AGENTS.md": "Use spaces." });
    const { files, checks, found } = await chain("claudeAgent");
    expect(states(files)).toEqual(["repo/CLAUDE.md loaded", "repo/AGENTS.md notLoaded"]);
    expect(checks.map(({ kind, path }) => `${kind} ${path}`)).toEqual([
      "notLoaded repo/AGENTS.md",
      "differ repo/CLAUDE.md",
    ]);
    expect(found).toBe(false);
  });

  it("reads personal files from a moved home folder", async () => {
    await write({ "home/.claude/CLAUDE.md": "Default.", "work-account/CLAUDE.md": "Moved." });
    const { files } = await chain("claudeAgent", "repo", NodePath.join(base, "work-account"));
    expect(states(files)).toEqual(["work-account/CLAUDE.md loaded"]);
  });
});

describe("a provider whose profile says less", () => {
  it("shows its files as unknown and names what it cannot answer", async () => {
    await write({ "repo/AGENTS.md": "Rules.", "repo/CLAUDE.md": "Other." });
    const { files, unknownLevels } = await chain("opencode");
    expect(states(files)).toEqual(["repo/AGENTS.md unknown", "repo/CLAUDE.md notLoaded"]);
    expect(unknownLevels).toEqual(["managed", "user", "project"]);
  });

  it("lists nothing for a provider with no profile", async () => {
    await write({ "repo/AGENTS.md": "Rules." });
    const { files, unknownLevels } = await chain("someNewProvider");
    expect(files).toEqual([]);
    expect(unknownLevels).toEqual(["managed", "user", "project", "subdirectory"]);
  });
});
