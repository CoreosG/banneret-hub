// oxlint-disable effecttsgo/node-builtin-import -- disposable home, project and state folders.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { builtInProfileData } from "../../../../../packages/banneret-plugin-kit/src/providerProfile/builtIn.ts";
import { builtInSecrets } from "../safety/secretScan.ts";
import { bundleShaOf, makeServedSkills, verifyBundle } from "../skills/served.ts";
import { nativeFiles } from "./files.ts";
import { instructionNotices } from "./instructions.ts";
import { planSetup, scanSetup } from "./plan.ts";

// A copy of the profiles that a test may take a path out of.
vi.mock(
  "../../../../../packages/banneret-plugin-kit/src/providerProfile/builtIn.ts",
  async (importOriginal) => {
    const actual = await importOriginal<object & { builtInProfileData: unknown }>();
    return { ...actual, builtInProfileData: structuredClone(actual.builtInProfileData) };
  },
);

const platform = Context.get(Context.empty(), HostProcess.Platform);
const cursor = builtInProfileData.find(({ id }) => id === "cursor")!;
const shipped = structuredClone(cursor);
const unknown = { unknown: "Not documented." };
const roots: string[] = [];

afterEach(async () => {
  Object.assign(cursor, structuredClone(shipped));
  for (const root of roots.splice(0)) await NodeFSP.rm(root, { recursive: true, force: true });
});

async function folders() {
  const root = await NodeFSP.realpath(
    await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "setup-sync-profiles-")),
  );
  roots.push(root);
  const home = NodePath.join(root, "home");
  const project = NodePath.join(root, "project");
  await NodeFSP.mkdir(home);
  await NodeFSP.mkdir(project);
  const write = async (relative: string, text: string, folder = home) => {
    const file = NodePath.join(folder, relative);
    await NodeFSP.mkdir(NodePath.dirname(file), { recursive: true });
    await NodeFSP.writeFile(file, text);
  };
  return { root, home, project, write };
}

const skillText = "---\nname: review\ndescription: Review links.\n---\nCheck headings.\n";
const server = '{"mcpServers":{"docs":{"command":"npx","args":["-y","docs@1.2.3"]}}}';

it("reads a path the profile leaves unknown as nothing to sync, never as a deletion", async () => {
  const f = await folders();
  for (const folder of [".claude", ".agents", ".cursor"])
    await f.write(`${folder}/skills/review/SKILL.md`, skillText);
  await f.write(".claude.json", server);
  await f.write(".cursor/mcp.json", server);
  await f.write(
    ".codex/config.toml",
    '[mcp_servers.docs]\ncommand = "npx"\nargs = ["-y", "docs@1.2.3"]\n',
  );
  const scan = () => scanSetup(nativeFiles(null, platform), f.home, null);
  const agreed = (await scan()).versions;
  expect(agreed["skill:review"]?.cursor).toEqual(expect.any(String));
  expect(agreed["server:docs"]?.cursor).toEqual(expect.any(String));

  cursor.skills.locations = unknown;
  cursor.mcp.configs = unknown;
  const after = await scan();
  expect(after.scan.cursor.paths).toMatchObject({ skills: null, servers: null });
  const plan = planSetup(after, agreed, []);
  expect(plan.writes).toEqual([]);
  expect(plan.hooks).toEqual([]);
  expect(plan.conflicts).toEqual([]);
});

it("refuses a Cursor server change when it cannot tell where Cursor's restrictions are", async () => {
  const f = await folders();
  await f.write(".claude.json", server);
  const copies = async () => {
    const plan = planSetup(await scanSetup(nativeFiles(null, platform), f.home, null), {}, []);
    return { to: plan.writes.map(({ change }) => change.provider), skips: plan.skips };
  };
  expect((await copies()).to).toContain("cursor");

  cursor.permissions = { files: unknown };
  const { to, skips } = await copies();
  expect(to).toEqual(["codex"]);
  expect(skips).toContainEqual(
    expect.objectContaining({ id: "server:docs", provider: "cursor", reason: "unsupported" }),
  );
});

it("leaves company skills where they are when their folder becomes unknown", async () => {
  const f = await folders();
  const engine = makeServedSkills(
    NodePath.join(f.root, "state"),
    f.home,
    nativeFiles(null, platform, {
      command: Context.get(Context.empty(), HostProcess.ExecutablePath),
      entrypoint: NodeURL.fileURLToPath(new URL("../../bin.ts", import.meta.url)),
    }),
  );
  const bundle = (text: string) => {
    const skills = [{ name: "review", description: "Review links.", text, locked: false }];
    return verifyBundle({ skills, bundleSha: bundleShaOf(skills) });
  };
  const relay = "https://relay.example.com";
  await engine.offer(relay, bundle(skillText), ["claudeCode", "cursor"]);
  await engine.apply();
  const installed = NodePath.join(f.home, ".cursor", "skills", "review", "SKILL.md");
  expect(await NodeFSP.readFile(installed, "utf8")).toBe(skillText);

  cursor.skills.locations = unknown;
  const view = await engine.offer(relay, bundle(`${skillText}Check links.\n`));
  expect(view.files.map(({ provider }) => provider)).not.toContain("cursor");
  await engine.apply();
  expect(await NodeFSP.readFile(installed, "utf8")).toBe(skillText);
});

it("compares the instruction files of every provider that has a profile", async () => {
  const f = await folders();
  for (const folder of [f.home, f.project]) await f.write("AGENTS.md", "Shared.", folder);
  for (const file of [
    ".config/opencode/AGENTS.md",
    ".gemini/GEMINI.md",
    ".codex/AGENTS.override.md",
  ])
    await f.write(file, "Its own.");
  for (const file of ["GEMINI.md", ".agents/AGENTS.md", "CLAUDE.local.md", "AGENTS.override.md"])
    await f.write(file, "Its own.", f.project);
  const found = async (project: string | null) =>
    (await instructionNotices(f.home, project, platform, builtInSecrets)).notices.map(
      ({ provider, source }) => [
        provider,
        NodePath.relative(project ?? f.home, source.path).replaceAll("\\", "/"),
      ],
    );
  expect(await found(null)).toEqual([
    ["opencode", ".config/opencode/AGENTS.md"],
    ["antigravity", ".gemini/GEMINI.md"],
  ]);
  expect(await found(f.project)).toEqual([
    ["antigravity", "GEMINI.md"],
    ["antigravity", ".agents/AGENTS.md"],
  ]);
});
