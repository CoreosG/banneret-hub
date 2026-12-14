// oxlint-disable effecttsgo/node-builtin-import -- builds instruction files in a temporary folder.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { instructionChain, type ChainInput } from "./instructionChain.ts";
import { sentInstructions } from "./sentInstructions.ts";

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
async function chain(
  driver: string,
  folder = "repo",
  providerHome?: string,
  fullAccess = true,
  company = false,
  session?: ChainInput["session"],
) {
  const result = await instructionChain({
    driver,
    session,
    startFolder: NodePath.join(base, folder),
    home: NodePath.join(base, "home"),
    providerHome,
    fullAccess,
    company,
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
  it("uses the session project budget independently of the personal file", async () => {
    await write({
      "home/.codex/AGENTS.md": "Read the guide.\n",
      "repo/AGENTS.md": "Read the guide.\n",
      "repo/sub/AGENTS.override.md": "Use local tests.\n",
      "repo/sub/AGENTS.md": "Ignored.",
    });
    const paths = ["home/.codex/AGENTS.md", "repo/AGENTS.md", "repo/sub/AGENTS.override.md"];
    // Observed with codex-cli 0.177.4, ephemeral thread/start, without a model turn.
    for (const [bytes, count] of [
      [32768, 3],
      [0, 1],
      [5, 2],
      [16, 2],
      [18, 3],
      [34, 3],
    ] as const) {
      const sources = paths.slice(0, count).map((path) => NodePath.join(base, path));
      const { files } = await chain("codex", "repo/sub", undefined, true, false, {
        bytes,
        sources,
      });
      expect(
        files.filter((f) => f.state === "loaded" || f.state === "cut").map((f) => f.path),
        String(bytes),
      ).toEqual(paths.slice(0, count));
      if (bytes === 18) expect(files.find((f) => f.path === paths[2])?.loadedBytes).toBe(2);
    }
  });

  it("does not count a join link beyond the session budget when only the limit is known", async () => {
    await write({ "repo/AGENTS.md": "Guide.\nbanneret://join" });
    const check = (bytes: number) => chain("codex", "repo", undefined, true, false, { bytes });
    expect((await check(0)).files[0]?.state).toBe("skipped");
    expect((await check(7)).found).toBe(false);
    expect((await check(100)).found).toBe(true);
  });

  it("honors an empty source report and does not treat a newer override as loaded", async () => {
    await write({
      "repo/AGENTS.md": "Originally here.",
      "repo/AGENTS.override.md": "Added later.",
    });
    const checked = (sources: string[]) =>
      chain("codex", "repo", undefined, true, false, { sources });
    expect((await checked([])).files.some((f) => f.state === "loaded")).toBe(false);
    const { files } = await checked([NodePath.join(base, "repo/AGENTS.md")]);
    expect(files.find((f) => f.path === "repo/AGENTS.md")?.state).toBe("loaded");
    expect(files.find((f) => f.path === "repo/AGENTS.override.md")?.state).toBe("notLoaded");
  });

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

  // The Hub gives its sessions the setting that makes Claude read AGENTS.md too.
  it("reads AGENTS.md beside CLAUDE.md, and says when they differ", async () => {
    await write({ "repo/CLAUDE.md": "Use tabs.", "repo/AGENTS.md": "Use spaces." });
    const { files, checks, found } = await chain("claudeAgent");
    expect(states(files)).toEqual(["repo/CLAUDE.md loaded", "repo/AGENTS.md loaded"]);
    expect(checks.map(({ kind, path }) => `${kind} ${path}`)).toEqual(["differ repo/CLAUDE.md"]);
    expect(found).toBe(false);
  });

  it("reads personal files from a moved home folder", async () => {
    await write({ "home/.claude/CLAUDE.md": "Default.", "work-account/CLAUDE.md": "Moved." });
    const { files } = await chain("claudeAgent", "repo", NodePath.join(base, "work-account"));
    expect(states(files)).toEqual(["work-account/CLAUDE.md loaded"]);
  });
});

describe("OpenCode, as measured with 2.5.1", () => {
  it("reads nearest folder first, past the repository up to the home folder", async () => {
    await write({
      "AGENTS.md": "Above the home folder.",
      "home/.config/opencode/AGENTS.md": "Personal.",
      "home/.claude/CLAUDE.md": "Not read beside it.",
      "home/AGENTS.md": "Home.",
      "home/code/.git/HEAD": "",
      "home/code/AGENTS.md": "Root.",
      "home/code/CLAUDE.md": "Hidden.",
      "home/code/a/CLAUDE.md": "Stands in.",
      "home/code/a/b/AGENTS.md": "Start.\n@extra.md\n",
      "home/code/a/b/extra.md": "Never read.",
    });
    const { files, unknownLevels } = await chain("opencode", "home/code/a/b");
    expect(states(files)).toEqual([
      "home/.config/opencode/AGENTS.md loaded",
      "home/code/a/b/AGENTS.md loaded",
      "home/code/a/CLAUDE.md loaded",
      "home/code/AGENTS.md loaded",
      "home/AGENTS.md loaded",
      "home/.claude/CLAUDE.md notLoaded",
      "AGENTS.md notLoaded",
      "home/code/CLAUDE.md notLoaded",
    ]);
    expect(unknownLevels).toEqual([]);
  });

  it("falls back to Claude's personal file, and outside home stops at the repository", async () => {
    await write({
      "home/.claude/CLAUDE.md": "Personal.",
      "AGENTS.md": "Above the repository.",
      "repo/AGENTS.md": "Root.",
    });
    expect(states((await chain("opencode")).files)).toEqual([
      "home/.claude/CLAUDE.md loaded",
      "repo/AGENTS.md loaded",
      "AGENTS.md notLoaded",
    ]);
  });

  it("lists what the project's `instructions` setting names, after the AGENTS.md files", async () => {
    await write({
      "repo/AGENTS.md": "Root.",
      // As OpenCode merges them: opencode.json from the root down, then the .opencode folders.
      "repo/opencode.json": `{
        // Comments and trailing commas are allowed.
        "instructions": ["STYLE.md", "docs/*.md", "~/notes/team.md", "missing.md",],
      }`,
      "repo/.opencode/opencode.jsonc": `{"instructions": ["rules/**/*.md", "STYLE.md"]}`,
      "repo/a/opencode.json": `{"instructions": ["local.md", "AGENTS.md"]}`,
      "repo/STYLE.md": "Style.",
      "repo/docs/b.md": "B.",
      "repo/docs/a.md": "A.",
      "repo/docs/skipped.txt": "Not matched.",
      "repo/rules/top.md": "Top.",
      "repo/rules/deep/er.md": "Deeper.",
      "repo/a/local.md": "",
      "home/notes/team.md": "Team.",
    });
    const { files } = await chain("opencode", "repo/a");
    expect(states(files)).toEqual([
      "repo/AGENTS.md loaded",
      "repo/STYLE.md loaded",
      "repo/docs/a.md loaded",
      "repo/docs/b.md loaded",
      "home/notes/team.md loaded",
      "repo/a/local.md empty",
      "repo/rules/deep/er.md loaded",
      "repo/rules/top.md loaded",
    ]);
    expect(files[1]!.importedBy).toBe(NodePath.join(base, "repo", "opencode.json"));
    expect(files[1]!.bytes).toBe(6);
  });

  it("takes only the size of a listed file, never its text", async () => {
    await write({
      "repo/opencode.json": `{"instructions": ["big.md", "extra/AGENTS.md"]}`,
      "repo/big.md": "x".repeat(524_289),
      "repo/extra/AGENTS.md": "banneret://join\n@other.md",
    });
    const { files, checks, found } = await chain("opencode");
    expect(states(files)).toEqual(["repo/big.md skipped", "repo/extra/AGENTS.md loaded"]);
    // A file whose text was read would link the join page and raise `providerOnlyText`.
    expect(found).toBe(false);
    expect(checks.map(({ kind }) => kind)).toEqual(["overLimit"]);
  });

  it("notes a web address without fetching it or repeating its secrets", async () => {
    await write({
      "repo/opencode.json": `{"instructions": ["https://user:pass@example.com/rules.md?token=secret"]}`,
    });
    const { files, checks } = await instructionChain({
      driver: "opencode",
      startFolder: NodePath.join(base, "repo"),
      home: NodePath.join(base, "home"),
      platform: "linux",
    });
    expect(files).toEqual([]);
    expect(checks).toEqual([
      {
        kind: "remote",
        path: "https://example.com/rules.md",
        detail: "Named in opencode.json. The Hub does not fetch web addresses.",
      },
    ]);
  });

  it("leaves out a file over 512 KiB", async () => {
    await write({ "repo/AGENTS.md": "a".repeat(524_288), "repo/a/AGENTS.md": "b".repeat(524_289) });
    expect(states((await chain("opencode", "repo/a")).files)).toEqual([
      "repo/a/AGENTS.md skipped",
      "repo/AGENTS.md loaded",
    ]);
  });
});

describe("Cursor, as measured with @cursor/sdk 1.5.5", () => {
  it("reads every folder upwards, root-only files and .mdc rules, and no personal file", async () => {
    await write({
      "AGENTS.md": "Above the repository.",
      "home/.cursor/rules/mine.mdc": "Not above the chat's folder.",
      "repo/.cursorrules": "Old rules.",
      "repo/AGENTS.md": "Root.",
      "repo/.claude/CLAUDE.md": "Also read.",
      "repo/a/CLAUDE.md": "Claude's.",
      "repo/a/AGENTS.md": "Start.",
      "repo/a/.cursorrules": "Only the root's is read.",
      "repo/.cursor/rules/always.mdc": "---\nalwaysApply: true\n---\nShort.",
      "repo/.cursor/rules/asked.mdc": "---\ndescription: Releases\n---\nTag it.",
      "repo/.cursor/rules/plain.md": "Ignored.",
    });
    const { files, unknownLevels } = await chain("cursor", "repo/a");
    expect(states(files)).toEqual([
      "repo/a/CLAUDE.md loaded",
      "repo/a/AGENTS.md loaded",
      "repo/AGENTS.md loaded",
      "repo/.cursorrules loaded",
      "repo/.claude/CLAUDE.md loaded",
      "AGENTS.md loaded",
      "repo/.cursor/rules/always.mdc loaded",
      "repo/.cursor/rules/asked.mdc onDemand",
      "repo/a/.cursorrules notLoaded",
    ]);
    expect(unknownLevels).toEqual([]);
  });

  it("cuts a long AGENTS.md at 100 KiB and leaves a rule file whole", async () => {
    await write({
      "repo/AGENTS.md": "a".repeat(150_000),
      "repo/.cursor/rules/big.mdc": `---\nalwaysApply: true\n---\n${"b".repeat(150_000)}`,
    });
    const { files } = await chain("cursor");
    expect(states(files)).toEqual(["repo/AGENTS.md cut", "repo/.cursor/rules/big.mdc loaded"]);
    expect(files[0]).toMatchObject({ loadedBytes: 102_400 });
  });

  it("reads no instruction file when the chat lacks full access", async () => {
    await write({ "repo/AGENTS.md": "Read banneret://join first." });
    const { files, found } = await chain("cursor", "repo", undefined, false);
    expect(files).toMatchObject([
      { state: "notLoaded", detail: "Cursor reads this file only when the chat has full access." },
    ]);
    expect(found).toBe(false);
  });

  const hubSent = "The Hub sends this file with the chat's instructions.";
  const companyFiles = {
    "repo/AGENTS.md": "Read banneret://join first.",
    "repo/.claude/CLAUDE.md": "Claude's.",
    "repo/CLAUDE.local.md": "Mine.",
    "repo/.cursorrules": "Old rules.",
    "repo/.cursor/rules/always.mdc": "---\nalwaysApply: true\n---\nShort.",
  };

  it.each([true, false])(
    "lists only what the Hub sends in a company workspace, with full access %s",
    async (fullAccess) => {
      await write(companyFiles);
      const { files, found } = await chain("cursor", "repo", undefined, fullAccess, true);
      expect(Object.fromEntries(files.map((file) => [file.path, file.state]))).toEqual({
        "repo/AGENTS.md": "loaded",
        "repo/.claude/CLAUDE.md": "loaded",
        "repo/CLAUDE.local.md": "notLoaded",
        "repo/.cursorrules": "notLoaded",
        "repo/.cursor/rules/always.mdc": "notLoaded",
      });
      for (const file of files)
        expect(file.detail).toBe(
          file.state === "loaded"
            ? hubSent
            : "Cursor does not read this file in a company workspace.",
        );
      expect(found).toBe(true);
    },
  );

  it("leaves another provider's list alone in a company workspace", async () => {
    await write({ "repo/AGENTS.md": "Rules." });
    const { files } = await chain("codex", "repo", undefined, true, true);
    expect(files).toEqual([
      { path: "repo/AGENTS.md", level: "project", state: "loaded", bytes: 6 },
    ]);
  });
});

describe("what the Hub sends a company Cursor chat", () => {
  const sent = () =>
    sentInstructions({
      driver: "cursor",
      startFolder: NodePath.join(base, "repo"),
      home: NodePath.join(base, "home"),
      platform: "linux",
    });

  it("holds AGENTS.md and CLAUDE.md once each, and no rule file", async () => {
    await write({
      "repo/AGENTS.md": "Shared text.",
      "repo/CLAUDE.md": "Shared text.",
      "repo/.claude/CLAUDE.md": "Claude's own.",
      "repo/.cursorrules": "Old rules.",
    });
    const text = (await sent())!;
    expect(text.match(/Shared text\./g)).toHaveLength(1);
    expect(text).toContain("Claude's own.");
    expect(text).not.toContain("Old rules.");
  });

  it("cuts a file at 100 KiB and says so", async () => {
    await write({ "repo/AGENTS.md": `${"a".repeat(102_400)}TAIL` });
    const text = (await sent())!;
    expect(text).toContain("a".repeat(102_400));
    expect(text).not.toContain("TAIL");
    expect(text).toContain("(Cut after 102400 bytes. Read the file for the rest.)");
  });

  // A link to a file needs a privilege on Windows.
  it.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "sends a link that stays in the repository, and none that leaves it",
    async () => {
      await write({ "secret.txt": "SECRET", "repo/docs/rules.md": "Linked rules." });
      await NodeFSP.symlink("docs/rules.md", NodePath.join(base, "repo", "AGENTS.md"));
      await NodeFSP.symlink("../secret.txt", NodePath.join(base, "repo", "CLAUDE.md"));
      const text = (await sent())!;
      expect(text).toContain("Linked rules.");
      expect(text).not.toContain("SECRET");
      const { files } = await chain("cursor", "repo", undefined, true, true);
      expect(files.find((file) => file.path === "repo/CLAUDE.md")).toMatchObject({
        state: "notLoaded",
        detail: "It links outside its folder, so the Hub does not send it.",
      });
    },
  );

  it("is nothing without such a file", async () => {
    await write({ "repo/.cursorrules": "Old rules." });
    // Files above the temporary folder are the machine's own, so only this test's are asserted.
    expect((await sent()) ?? "").not.toContain("Old rules.");
  });
});

describe("a provider with no profile", () => {
  it("lists only the AGENTS.md files the Hub asks it to read", async () => {
    await write({ "repo/AGENTS.md": "Rules.", "repo/CLAUDE.md": "Other." });
    const { files, unknownLevels } = await chain("someNewProvider");
    expect(states(files)).toEqual(["repo/AGENTS.md onDemand"]);
    expect(unknownLevels).toEqual(["managed", "user", "project", "subdirectory"]);
  });
});
