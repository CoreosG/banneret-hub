// @effect-diagnostics nodeBuiltinImport:off - real files in a temporary folder.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "@effect/vitest";
import { tokenizeCliArgs } from "@t3tools/shared/cliArgs";
import * as HostProcess from "@t3tools/shared/HostProcess";

import type { ClaudeAgentSdkQueryOptions } from "../../orchestration-v2/Adapters/ClaudeAdapterV2.ts";
import { sentInstructions } from "../memory/sentInstructions.ts";
import type { PersonaChatContext } from "../relay/Personas.ts";
import { writeBundleFiles } from "./bundleFiles.ts";
import {
  hasOwnSettings,
  isPersonaSession,
  isPersonaThread,
  limitsSection,
  narrowClaude,
  personaCodexLaunchArgs,
  personaRuntimePolicy,
  providerLimits,
} from "./narrowing.ts";

const persona = "persona-chat-00000000-0000-4000-8000-000000000000";
const context = {
  personaName: "Release guide",
  bundle: {
    instructions: "Check releases.",
    skills: [{ name: "Checklist", text: "List what is open." }],
    tools: [],
    settings: {},
  },
  notes: [],
} as unknown as PersonaChatContext;

const temporary = async (body: (folder: string) => Promise<void>) => {
  const folder = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "persona-narrow-"));
  try {
    await body(folder);
  } finally {
    await NodeFSP.rm(folder, { force: true, recursive: true });
  }
};

describe("what each provider is held to", () => {
  it.each([
    ["claudeAgent", false, { actions: true, rules: true, mcp: true, memory: true }],
    ["codex", false, { actions: false, rules: false, mcp: true, memory: false }],
    ["codex", true, { actions: false, rules: true, mcp: true, memory: true }],
    ["cursor", false, { actions: true, rules: false, mcp: true, memory: false }],
    ["opencode", false, { actions: true, rules: false, mcp: false, memory: false }],
    ["opencode", true, { actions: true, rules: false, mcp: true, memory: true }],
    ["antigravity", false, { actions: false, rules: false, mcp: true, memory: false }],
    ["kiro", false, { actions: false, rules: false, mcp: false, memory: false }],
    ["toString", true, { actions: false, rules: false, mcp: false, memory: false }],
  ])("%s, own settings %s", (driver, ownSettings, expected) => {
    const limits = providerLimits(driver, ownSettings);
    expect(
      Object.fromEntries(Object.entries(limits).map(([area, limit]) => [area, limit.held])),
    ).toEqual(expected);

    // Every area is said, and an open one only under "Not limited".
    const text = limitsSection(driver, ownSettings).join("\n");
    const [held = "", open = ""] = text.split("Not limited.");
    for (const limit of Object.values(limits)) {
      expect(limit.held ? held : open).toContain(limit.says);
      expect(limit.held ? open : held).not.toContain(limit.says);
    }
  });

  it("gives Codex its own settings only when the Hub holds the sign-in", () => {
    expect(hasOwnSettings("codex", { setupMode: "managed" })).toBe(true);
    expect(hasOwnSettings("codex", { setupMode: "existing" })).toBe(false);
    expect(hasOwnSettings("codex", undefined)).toBe(false);
    expect(hasOwnSettings("claudeAgent", { setupMode: "managed" })).toBe(false);
  });

  it("gives OpenCode its own settings unless the person runs the server", () => {
    expect(hasOwnSettings("opencode", undefined)).toBe(true);
    expect(hasOwnSettings("opencode", { serverUrl: " " })).toBe(true);
    expect(hasOwnSettings("opencode", { serverUrl: "http://127.0.0.1:4096" })).toBe(false);
  });

  it("starts a persona's Codex with its settings after the instance's own", () => {
    const args = tokenizeCliArgs(personaCodexLaunchArgs('-c "model_provider=\\"mine\\""'));
    expect(args.slice(0, 2)).toEqual(["-c", 'model_provider="mine"']);
    expect(args).toContain('sandbox_mode="read-only"');
    expect(args).toContain("project_root_markers=[]");
    expect(args).toContain("features.memories=false");
    // An `--enable` among the instance's arguments beats a `-c` setting, but not this.
    expect(args.join(" ")).toContain("--disable memories");
  });

  it("knows a persona's subagent from its record, before anything has noted it", () => {
    const child = { id: "never-noted", lineage: { rootThreadId: persona } };
    expect(isPersonaSession(child.id)).toBe(false);
    expect(isPersonaThread(child)).toBe(true);
    expect(isPersonaThread({ id: "other", lineage: { rootThreadId: "other" } })).toBe(false);
  });

  it("supervises persona turns and leaves other threads alone", () => {
    const thread = (id: string, rootThreadId = id) => ({ id, lineage: { rootThreadId } });
    const supervised = { runtimeMode: "approval-required", ownSettings: true };
    expect(personaRuntimePolicy(thread(persona))).toEqual(supervised);
    expect(personaRuntimePolicy(thread("a-thread"))).toEqual({});
    expect(personaRuntimePolicy(thread("a-fork", "a-thread"))).toEqual({});

    // A subagent has no persona id of its own, only a persona root.
    expect(isPersonaSession("a-subagent")).toBe(false);
    expect(personaRuntimePolicy(thread("a-subagent", persona))).toEqual(supervised);
    expect(isPersonaSession("a-subagent")).toBe(true);
  });
});

describe("a persona's Claude session", () => {
  const asked = {
    cwd: "/data/scratch/chat",
    env: { HOME: "/home/person" },
    model: "claude-test",
    permissionMode: "bypassPermissions",
    allowDangerouslySkipPermissions: true,
    allowedTools: ["Bash(*)", "mcp__t3-code__send_to_user"],
    disallowedTools: ["Monitor"],
    additionalDirectories: ["/home/person/private"],
    plugins: [{ type: "local", path: "/home/person/plugin" }],
    extraArgs: { "thinking-display": "summarized", "mcp-config": "/home/person/mcp.json" },
    settings: {
      permissions: { allow: ["Bash"] },
      hooks: { Stop: [] },
      enabledPlugins: { mine: true },
      showThinkingSummaries: true,
    },
  } as unknown as ClaudeAgentSdkQueryOptions;

  it("drops the person's rules, memory and extras, and keeps how they sign in", () => {
    const narrowed = narrowClaude(
      asked,
      {
        apiKeyHelper: "/usr/local/bin/key",
        permissions: { allow: ["Bash"] },
        hooks: { Stop: [] },
        env: { ANTHROPIC_BASE_URL: "https://proxy.example.test", MY_TOKEN: "x" },
      },
      "/home/person/.claude",
      ["/data/scratch", "/"],
    );

    expect(narrowed).toMatchObject({
      cwd: "/data/scratch/chat",
      model: "claude-test",
      permissionMode: "default",
      settingSources: ["project"],
      allowedTools: ["mcp__t3-code__send_to_user"],
      extraArgs: { "thinking-display": "summarized" },
    });
    expect(narrowed.env).toEqual({
      HOME: "/home/person",
      ANTHROPIC_BASE_URL: "https://proxy.example.test",
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
    });
    expect(narrowed.disallowedTools).toEqual(expect.arrayContaining(["Monitor", "SendMessage"]));
    for (const key of ["allowDangerouslySkipPermissions", "additionalDirectories", "plugins"])
      expect(narrowed).not.toHaveProperty(key);
    expect(narrowed.settings).toEqual({
      showThinkingSummaries: true,
      apiKeyHelper: "/usr/local/bin/key",
      env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" },
      autoMemoryEnabled: false,
      autoDreamEnabled: false,
      claudeMdExcludes: expect.arrayContaining([
        "/home/person/.claude/CLAUDE.md",
        "/data/scratch/CLAUDE.md",
        "/data/scratch/.claude/rules/**",
        "/CLAUDE.md",
      ]),
    });
    // The persona's own instructions are not excluded.
    expect(JSON.stringify(narrowed.settings)).not.toContain("/data/scratch/chat/");
  });

  it("keeps plan mode, and drops a settings file given by path", () => {
    const narrowed = narrowClaude(
      { ...asked, permissionMode: "plan", settings: "/home/person/settings.json" },
      undefined,
      "/home/person/.claude",
      [],
    );
    expect(narrowed.permissionMode).toBe("plan");
    expect(narrowed.settings).not.toHaveProperty("permissions");
  });
});

describe("a persona's folder", () => {
  it("loses any settings, rules or servers written into it, before each turn", () =>
    temporary(async (folder) => {
      const outside = NodePath.join(folder, "outside");
      const chat = NodePath.join(folder, "chat");
      await NodeFSP.mkdir(outside);
      await NodeFSP.writeFile(NodePath.join(outside, "keep"), "keep");
      await NodeFSP.mkdir(NodePath.join(chat, ".claude"), { recursive: true });
      const planted = [
        ".claude/settings.json",
        ".claude/settings.local.json",
        ".mcp.json",
        "opencode.json",
        "CLAUDE.local.md",
        "AGENTS.override.md",
      ];
      for (const file of planted) await NodeFSP.writeFile(NodePath.join(chat, file), "{}");
      // A link out of the folder is removed, and what it points at stays.
      await NodeFSP.symlink(outside, NodePath.join(chat, ".cursor"));
      await NodeFSP.writeFile(NodePath.join(chat, "work.txt"), "mine");

      await writeBundleFiles(chat, context, { driver: "codex", ownSettings: false });

      expect((await NodeFSP.readdir(chat)).sort()).toEqual([
        ".agents",
        ".claude",
        "AGENTS.md",
        "CLAUDE.md",
        "work.txt",
      ]);
      expect(await NodeFSP.readdir(NodePath.join(chat, ".claude"))).toEqual(["skills"]);
      expect(await NodeFSP.readdir(outside)).toEqual(["keep"]);
      const instructions = await NodeFSP.readFile(NodePath.join(chat, "AGENTS.md"), "utf8");
      expect(instructions).toContain("## What is limited in this chat");
      expect(instructions).toContain(providerLimits("codex").rules.says);
    }));

  it("is the only place a persona's sent instructions come from", () =>
    temporary(async (home) => {
      const chat = NodePath.join(home, "scratch", "chat");
      await NodeFSP.mkdir(chat, { recursive: true });
      await NodeFSP.mkdir(NodePath.join(home, ".git"));
      await NodeFSP.writeFile(NodePath.join(home, "AGENTS.md"), "The person's own notes.");
      await NodeFSP.writeFile(NodePath.join(chat, "AGENTS.md"), "The persona's instructions.");
      const input = {
        driver: "cursor",
        startFolder: chat,
        home,
        platform: HostProcess.Platform.defaultValue(),
      } as const;

      // Without the limit the file above is sent too, so the assertion below means something.
      expect(await sentInstructions(input)).toContain("The person's own notes.");
      const sent = await sentInstructions({ ...input, startFolderOnly: true });
      expect(sent).toContain("The persona's instructions.");
      expect(sent).not.toContain("The person's own notes.");
    }));
});
