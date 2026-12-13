// oxlint-disable effecttsgo/node-builtin-import -- Fixtures use temporary homes and projects.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { afterEach, expect, it } from "vite-plus/test";
import { builtInSecrets } from "../safety/secretScan.ts";
import { makeSetupSync } from "./engine.ts";
import { nativeFiles } from "./files.ts";
import { instructionNotices } from "./instructions.ts";
import { planProposal, planSetup, scanSetup } from "./plan.ts";

const platform = HostProcess.Platform.defaultValue();
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await NodeFSP.rm(root, { recursive: true, force: true });
});

async function fixture() {
  const root = await NodeFSP.realpath(
    await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "cursor-setup-sync-")),
  );
  roots.push(root);
  const home = NodePath.join(root, "home");
  const project = NodePath.join(root, "project");
  const state = NodePath.join(root, "state");
  await NodeFSP.mkdir(home);
  await NodeFSP.mkdir(project);
  const cursor = NodePath.join(project, ".cursor");
  async function write(relative: string, text: string, scope = project) {
    const file = NodePath.join(scope, relative);
    await NodeFSP.mkdir(NodePath.dirname(file), { recursive: true });
    await NodeFSP.writeFile(file, text);
  }
  const scan = (scope: string | null = project) =>
    scanSetup(nativeFiles(null, platform), home, scope);
  return { home, project, state, cursor, write, scan };
}

const skill = "---\nname: review\ndescription: Review links.\n---\nCheck headings.\n";
const nativeHook = '{"version":1,"hooks":{"sessionStart":[{"command":"echo \'Review links\'"}]}}';

it("reads Cursor skills, commands, servers and equivalent hooks in their native scope", async () => {
  const f = await fixture();
  await f.write(".cursor/skills/review/SKILL.md", skill);
  await f.write(".cursor/skills/review/refs/example.txt", "A reference.");
  await f.write(".cursor/commands/review.md", "Review links.");
  await f.write(
    ".cursor/mcp.json",
    '{"mcpServers":{"docs":{"command":"npx","args":["-y","docs@1.2.3"]}}}',
  );
  await f.write(".cursor/hooks.json", nativeHook);
  const plan = planSetup(await f.scan(), {}, []);
  const destinations = plan.writes.map(({ change }) => [
    change.id,
    change.provider,
    change.approval,
  ]);
  expect(destinations).toEqual(
    expect.arrayContaining([
      ["server:docs", "claudeCode", "confirm"],
      ["server:docs", "codex", "confirm"],
    ]),
  );
  expect(plan.writes).toHaveLength(2);
  expect(plan.hooks.find(({ file }) => file.path.endsWith("example.txt"))?.file.after).toBe(
    "A reference.",
  );
  expect(plan.hooks.map(({ change }) => [change.id, change.provider, change.approval])).toEqual(
    expect.arrayContaining([
      ["hook:SessionStart", "claudeCode", "hook"],
      ["hook:SessionStart", "codex", "hook"],
      ["skill:review", "claudeCode", "hook"],
      ["skill:review", "codex", "hook"],
      ["prompt:review", "claudeCode", "hook"],
    ]),
  );
  expect(plan.skips).toContainEqual(
    expect.objectContaining({ id: "prompt:review", provider: "codex", reason: "unsupported" }),
  );
  expect(planSetup(await f.scan(null), {}, []).writes).toEqual([]);
});

it("requires hook approval before applying a proposed plain command", async () => {
  const f = await fixture();
  const snapshot = await f.scan(null);
  for (const provider of ["claudeCode", "codex", "cursor"] as const) {
    const writes = planProposal(
      snapshot,
      "prompt:review",
      provider,
      '{"text":"Review the links."}',
    );
    expect(writes.map(({ change }) => change.approval)).toEqual(["hook"]);
  }
});

it("holds a companion removal for approval even when the skill definition stays the same", async () => {
  const f = await fixture();
  for (const root of [".cursor", ".claude", ".agents"]) {
    await f.write(`${root}/skills/review/SKILL.md`, skill);
    await f.write(`${root}/skills/review/check.txt`, "echo check");
  }
  const agreed = (await f.scan()).versions;
  await NodeFSP.unlink(NodePath.join(f.cursor, "skills/review/check.txt"));
  const plan = planSetup(await f.scan(), agreed, []);
  expect(plan.writes).toEqual([]);
  expect(plan.hooks.map(({ change }) => [change.provider, change.after.text])).toEqual([
    ["claudeCode", null],
    ["codex", null],
  ]);
});

it.each([
  ["linux", "/etc/cursor/hooks.json"],
  ["darwin", "/Library/Application Support/Cursor/hooks.json"],
] as const)(
  "reads %s enterprise hook policy and names each blocked server",
  async (os, enterprisePath) => {
    const f = await fixture();
    await f.write(
      ".cursor/mcp.json",
      '{"mcpServers":{"first":{"command":"mcp"},"second":{"command":"mcp"}}}',
    );
    await f.write(".mcp.json", '{"mcpServers":{"incoming":{"command":"mcp"}}}');
    const native = nativeFiles(null, platform);
    const policy = '{"version":1,"hooks":{"beforeMCPExecution":[{"command":"./local-policy"}]}}';
    async function inspect(text: string) {
      const reader = {
        ...native,
        read: async (path: string, options?: { allowTracked?: boolean }) =>
          path === enterprisePath
            ? { text, stamp: { hash: "fixture", mtime: "1", mode: 0o644, uid: 1, gid: 1 } }
            : native.read(path, options),
      };
      return planSetup(
        await scanSetup(reader, f.home, f.project, builtInSecrets, true, os),
        {},
        [],
      );
    }
    const blocked = await inspect(policy);
    expect(
      blocked.writes.every(
        ({ change }) => change.id === "server:incoming" && change.provider === "codex",
      ),
    ).toBe(true);
    for (const id of ["server:first", "server:second", "server:incoming"]) {
      expect(blocked.skips).toContainEqual(
        expect.objectContaining({
          id,
          reason: "unsupported",
          detail: expect.stringMatching(/enterprise.*hook/i),
        }),
      );
    }
    expect(JSON.stringify(blocked)).not.toContain("./local-policy");
    expect(
      (await inspect("invalid JSON")).writes.every(
        ({ change }) => change.id === "server:incoming" && change.provider === "codex",
      ),
    ).toBe(true);
    expect(
      (await inspect(nativeHook)).writes.some(({ change }) => change.id === "server:first"),
    ).toBe(true);
  },
);

it("refuses credential-like endpoint paths without exposing the endpoint text", async () => {
  const f = await fixture();
  const paths = [
    "eb3ff2aa-4688-4906-ab31-ee1a4cb4abae",
    "abcdefghijklmnopqrstuvwxyz",
    "aB3_-aB3_-aB3_-aB3_-=",
    "key/short",
    "token/short",
    "secret/short",
    "%74oken/short",
    "abcdefghijklmnopqrstuvwxyz/../mcp",
  ];
  const mcpServers = Object.fromEntries(
    paths.map((path, index) => [`endpoint${index}`, { url: `https://example.invalid/${path}` }]),
  );
  await f.write(".cursor/mcp.json", JSON.stringify({ mcpServers }));
  const plan = planSetup(await f.scan(), {}, []);
  expect(plan.writes).toEqual([]);
  expect(plan.skips.map(({ id, reason }) => [id, reason])).toEqual(
    paths.map((_, index) => [`server:endpoint${index}`, "secret"]),
  );
  expect(JSON.stringify(plan)).not.toContain("https://example.invalid/");

  await f.write(".mcp.json", '{"mcpServers":{"docs":{"command":"mcp"}}}');
  const snapshot = await f.scan();
  expect(() =>
    planProposal(snapshot, "server:docs", "cursor", '{"url":"https:example.invalid/token/short"}'),
  ).toThrow("secret");
  expect(planSetup(snapshot, {}, []).skips).toContainEqual({
    id: "server:docs",
    provider: "cursor",
    reason: "secret",
  });
});

it("holds Cursor MCP servers in place when a project hook can restrict tool calls", async () => {
  const f = await fixture();
  await f.write(".cursor/mcp.json", '{"mcpServers":{"docs":{"command":"mcp"}}}');
  await f.write(
    ".cursor/hooks.json",
    '{"version":1,"hooks":{"preToolUse":[{"command":"./local-policy"}]}}',
  );
  const plan = planSetup(await f.scan(), {}, []);
  expect(plan.writes).toEqual([]);
  for (const provider of ["claudeCode", "codex"] as const) {
    expect(plan.skips).toContainEqual(
      expect.objectContaining({
        id: "server:docs",
        provider,
        reason: "unsupported",
        detail: expect.stringMatching(/project hook/i),
      }),
    );
  }
  expect(JSON.stringify(plan)).not.toContain("./local-policy");
});

it("lists unsafe MCP server names without including the original names", async () => {
  const f = await fixture();
  await f.write(
    ".cursor/mcp.json",
    '{"mcpServers":{"cursor bad name":{"command":"mcp"},"other bad name":{"command":"mcp"}}}',
  );
  await f.write(".mcp.json", '{"mcpServers":{"claude bad name":{"command":"mcp"}}}');
  await f.write(".codex/config.toml", '[mcp_servers."codex bad name"]\ncommand = "mcp"');
  const plan = planSetup(await f.scan(), {}, []);
  expect(plan.writes).toEqual([]);
  expect(plan.skips.map(({ provider }) => provider)).toEqual([
    "claudeCode",
    "codex",
    "cursor",
    "cursor",
  ]);
  expect(
    plan.skips.every(
      ({ id, reason }) =>
        /MCP server with an unsupported name/.test(id) && reason === "unsupported",
    ),
  ).toBe(true);
  expect(JSON.stringify(plan)).not.toContain("bad name");
});

it("renders native Cursor JSON and leaves hooks pending approval", async () => {
  const f = await fixture();
  const original = '\uFEFF{\r\n  "mcpServers": {"local": {"command": "docs"}}\r\n}\r\n';
  await f.write(".cursor/mcp.json", original);
  await f.write(
    ".mcp.json",
    '{"mcpServers":{"docs":{"type":"http","url":"https://example.invalid/mcp"}}}',
  );
  await f.write(
    ".claude/settings.local.json",
    '{"hooks":{"SessionStart":[{"hooks":[{"type":"command","command":"echo \'Review links\'"}]}]}}',
  );
  const plan = planSetup(await f.scan(), {}, []);
  const server = plan.writes.find(
    ({ change }) => change.id === "server:docs" && change.provider === "cursor",
  )!;
  expect(server.file.before).toBe(original);
  expect(server.change.approval).toBe("confirm");
  expect(server.file.after?.startsWith("\uFEFF")).toBe(true);
  expect(server.file.after?.replaceAll("\r\n", "")).not.toContain("\n");
  expect(JSON.parse(server.file.after!.slice(1))).toEqual({
    mcpServers: {
      docs: { url: "https://example.invalid/mcp" },
      local: { command: "docs" },
    },
  });
  const hook = plan.hooks.find(({ change }) => change.provider === "cursor")!;
  expect(JSON.parse(hook.file.after!)).toEqual(JSON.parse(nativeHook));
  expect(await NodeFSP.readdir(f.cursor)).toEqual(["mcp.json"]);
});

it("plans an edit to both other providers and stops when an independent edit competes", async () => {
  const f = await fixture();
  const cursorPath = ".cursor/mcp.json";
  const codexPath = ".codex/config.toml";
  const definition = (endpoint: string) =>
    JSON.stringify({ mcpServers: { docs: { url: endpoint } } });
  const original = "https://example.invalid/old";
  const edited = "https://example.invalid/cursor-edit";
  await f.write(cursorPath, definition(original));
  await f.write(".mcp.json", definition(original));
  await f.write(codexPath, `[mcp_servers.docs]\nurl = "${original}"\n`);
  const agreed = (await f.scan()).versions;

  await f.write(cursorPath, definition(edited));
  const edit = planSetup(await f.scan(), agreed, []);
  expect(edit.writes.map(({ change }) => change.provider)).toEqual(["claudeCode", "codex"]);
  expect(edit.writes.every(({ change }) => change.after.text?.includes(edited))).toBe(true);

  await f.write(codexPath, '[mcp_servers.docs]\nurl = "https://example.invalid/codex-edit"\n');
  const snapshot = await f.scan();
  const conflict = planSetup(snapshot, agreed, []);
  expect(conflict.writes).toEqual([]);
  expect(conflict.conflicts).toHaveLength(1);
  expect(conflict.conflicts[0]?.versions.cursor?.[0]?.text).toContain(edited);
  expect(
    planSetup(snapshot, agreed, [], { id: "server:docs", from: "cursor" }).writes.map(
      ({ change }) => change.provider,
    ),
  ).toEqual(["claudeCode", "codex"]);
});

it("keeps secrets, mixed line endings and restricted activations out of sync", async () => {
  const f = await fixture();
  const credential = "ghp_fakeCredential123456789";
  await f.write(
    ".cursor/mcp.json",
    JSON.stringify({
      mcpServers: {
        docs: { url: "https://example.invalid/mcp" },
        private: { url: "https://example.invalid/private", headers: { Authorization: credential } },
      },
    }),
  );
  await f.write(".cursor/cli.json", '{"permissions":{"deny":["Mcp(docs:erase)"]}}');
  await f.write(
    ".cursor/hooks.json",
    '{"version":1,"hooks":{"stop":[{"command":"./do-not-run"}]}}',
  );
  await f.write(".cursor/commands/review.md", "line one\r\nline two\n");
  await f.write(".claude/settings.local.json", '{"permissions":{"deny":["mcp__other__erase"]}}');
  await f.write(".mcp.json", '{"mcpServers":{"other":{"command":"tool"}}}');
  const plan = planSetup(await f.scan(), {}, []);
  expect(plan.writes).toEqual([]);
  expect(plan.hooks).toEqual([]);
  expect(plan.skips).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: "server:docs", provider: "codex", reason: "unsupported" }),
      expect.objectContaining({ id: "server:other", provider: "cursor", reason: "unsupported" }),
      expect.objectContaining({ id: "server:private", provider: "cursor", reason: "unsafe" }),
      expect.objectContaining({
        id: "prompt:review",
        provider: "cursor",
        reason: "mixedLineEndings",
      }),
      expect.objectContaining({ id: "hook:stop", provider: "cursor", reason: "unsupported" }),
    ]),
  );
  expect(JSON.stringify(plan)).not.toContain(credential);
});

it("compares eligible Cursor rules read-only and refuses a linked setup directory", async () => {
  const f = await fixture();
  await f.write("AGENTS.md", "Check the glossary.");
  await f.write(
    ".cursor/rules/review.mdc",
    "---\ndescription: Review routes\nglobs:\nalwaysApply: true\n---\nReview routes.\n",
  );
  await f.write(".cursor/rules/scoped.mdc", "---\nglobs: '*.ts'\n---\nOnly TypeScript.\n");
  const { notices, skips } = await instructionNotices(f.home, f.project, platform, builtInSecrets);
  expect(notices).toContainEqual(
    expect.objectContaining({
      provider: "cursor",
      source: {
        path: NodePath.join(f.cursor, "rules", "review.mdc"),
        text: "Review routes.\n",
      },
    }),
  );
  expect(skips).toContainEqual(
    expect.objectContaining({ id: "rule:scoped.mdc", reason: "unsupported" }),
  );
  expect(await NodeFSP.readFile(NodePath.join(f.project, "AGENTS.md"), "utf8")).toBe(
    "Check the glossary.",
  );

  await f.write("outside/review.md", "Outside the declared scope.", f.home);
  await NodeFSP.symlink(
    NodePath.join(f.home, "outside"),
    NodePath.join(f.cursor, "commands"),
    "junction",
  );
  const plan = planSetup(await f.scan(), {}, []);
  expect(plan.writes).toEqual([]);
  expect(plan.skips).toContainEqual({ id: "prompt", provider: "cursor", reason: "protected" });
});

it("reports a platform without a write path as unsupported and opens no provider paths", async () => {
  const f = await fixture();
  const engine = makeSetupSync(f.state, f.home, "freebsd", () => {
    throw new Error("provider filesystem opened");
  });
  const view = await engine.run("fixture", f.project, {
    kind: "status",
    includeInstructions: true,
  });
  expect(view).toMatchObject({ supported: false, enabled: false, instructions: [], preview: null });
  await expect(engine.run("fixture", f.project, { kind: "preview" })).rejects.toThrow(
    "unavailable",
  );
});
