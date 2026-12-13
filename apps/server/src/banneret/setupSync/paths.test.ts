// oxlint-disable effecttsgo/node-builtin-import -- Disposable trees stand in for a person's home and project.
// Every provider file setup sync reads or writes. Claude Code's and Codex's must not move.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import { describe, expect, it } from "vite-plus/test";

import { builtInSecrets } from "../safety/secretScan.ts";
import { adapters } from "./adapters.ts";
import { instructionNotices } from "./instructions.ts";
import { scanSetup } from "./plan.ts";

const platform = Context.get(Context.empty(), HostProcess.Platform);
const home = NodePath.resolve("/test-home");
const project = NodePath.resolve("/test-project");
/** `~/...` for the home folder, `./...` for the project, with forward slashes on every system. */
const short = (path: string) =>
  path.replace(home, "~").replace(project, ".").replaceAll(NodePath.sep, "/");

function pathsOf(provider: string, root: string | null) {
  const paths = adapters.find((adapter) => adapter.provider === provider)!.paths(home, root);
  return Object.fromEntries(
    Object.entries(paths).map(([kind, path]) => [
      kind,
      Array.isArray(path) ? path.map(short) : path && short(path as string),
    ]),
  );
}

/** Every path one scan opens on an empty machine. */
async function opened(root: string | null) {
  const seen = new Set<string>();
  const note = (path: string) => void seen.add(short(path));
  await scanSetup(
    {
      read: async (path) => (note(path), null),
      list: async (path) => (note(path), []),
    },
    home,
    root,
    builtInSecrets,
    true,
    "linux",
  );
  return [...seen].sort();
}

describe("setup sync's provider files", () => {
  it("writes the same personal files", () => {
    expect(pathsOf("claudeCode", null)).toEqual({
      skills: "~/.claude/skills",
      prompts: "~/.claude/commands",
      servers: "~/.claude.json",
      hooks: "~/.claude/settings.json",
    });
    expect(pathsOf("codex", null)).toEqual({
      skills: "~/.agents/skills",
      prompts: "~/.codex/prompts",
      servers: "~/.codex/config.toml",
      hooks: "~/.codex/hooks.json",
    });
    expect(pathsOf("cursor", null)).toEqual({
      skills: "~/.cursor/skills",
      prompts: "~/.cursor/commands",
      servers: "~/.cursor/mcp.json",
      hooks: "~/.cursor/hooks.json",
      permissions: ["~/.cursor/cli-config.json", "~/.cursor/permissions.json"],
    });
  });

  it("writes the same project files", () => {
    expect(pathsOf("claudeCode", project)).toEqual({
      skills: "./.claude/skills",
      prompts: "./.claude/commands",
      servers: "./.mcp.json",
      hooks: "./.claude/settings.local.json",
    });
    expect(pathsOf("codex", project)).toEqual({
      skills: "./.agents/skills",
      prompts: null,
      servers: "./.codex/config.toml",
      hooks: "./.codex/hooks.json",
    });
    expect(pathsOf("cursor", project)).toEqual({
      skills: "./.cursor/skills",
      prompts: "./.cursor/commands",
      servers: "./.cursor/mcp.json",
      hooks: "./.cursor/hooks.json",
      permissions: [
        "~/.cursor/cli-config.json",
        "~/.cursor/permissions.json",
        "./.cursor/cli.json",
      ],
    });
  });

  it("opens the same personal files in a scan", async () => {
    expect(await opened(null)).toMatchInlineSnapshot(`
      [
        "/etc/cursor/hooks.json",
        "~/.agents/skills",
        "~/.claude.json",
        "~/.claude/commands",
        "~/.claude/settings.json",
        "~/.claude/skills",
        "~/.codex/config.toml",
        "~/.codex/hooks.json",
        "~/.codex/prompts",
        "~/.cursor/cli-config.json",
        "~/.cursor/commands",
        "~/.cursor/hooks.json",
        "~/.cursor/mcp.json",
        "~/.cursor/permissions.json",
        "~/.cursor/skills",
      ]
    `);
  });

  it("opens the same project files in a scan", async () => {
    expect(await opened(project)).toMatchInlineSnapshot(`
      [
        "./.agents/skills",
        "./.claude/commands",
        "./.claude/settings.json",
        "./.claude/settings.local.json",
        "./.claude/skills",
        "./.codex/config.toml",
        "./.codex/hooks.json",
        "./.cursor/cli.json",
        "./.cursor/commands",
        "./.cursor/hooks.json",
        "./.cursor/mcp.json",
        "./.cursor/skills",
        "./.mcp.json",
        "/etc/cursor/hooks.json",
        "~/.cursor/cli-config.json",
        "~/.cursor/hooks.json",
        "~/.cursor/permissions.json",
      ]
    `);
  });

  it.each([
    [
      "personal",
      [
        ["claudeCode", ".claude/CLAUDE.md"],
        ["codex", ".codex/AGENTS.md"],
      ],
    ],
    [
      "project",
      [
        ["claudeCode", "CLAUDE.md"],
        ["claudeCode", ".claude/CLAUDE.md"],
        ["cursor", ".cursorrules"],
      ],
    ],
  ] as const)("compares the same %s instruction files", async (scope, files) => {
    const root = await NodeFSP.realpath(
      await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "hub-setup-paths-")),
    );
    try {
      for (const [, name] of [["shared", "AGENTS.md"] as const, ...files]) {
        await NodeFSP.mkdir(NodePath.dirname(NodePath.join(root, name)), { recursive: true });
        await NodeFSP.writeFile(NodePath.join(root, name), `Text of ${name}.`);
      }
      const { notices } = await instructionNotices(
        root,
        scope === "project" ? root : null,
        platform,
        builtInSecrets,
      );
      expect(
        notices.map((notice) => [
          notice.provider,
          NodePath.relative(root, notice.source.path).replaceAll(NodePath.sep, "/"),
        ]),
      ).toEqual(files);
    } finally {
      await NodeFSP.rm(root, { recursive: true, force: true });
    }
  });
});
