// @effect-diagnostics nodeBuiltinImport:off -- Tests use disposable filesystem trees and a deterministic clock.
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { makeSetupSync } from "./engine.ts";
import { nativeFiles, type SetupFiles } from "./files.ts";
import { localAdapters } from "./localAdapters.ts";
import { DEFAULT_BATCH_MS, PREVIEW_MS, RETENTION_MS } from "./model.ts";

const platformUnderTest = Context.get(Context.empty(), HostProcess.Platform);
const worker = {
  command: Context.get(Context.empty(), HostProcess.ExecutablePath),
  entrypoint: NodeURL.fileURLToPath(new URL("../../bin.ts", import.meta.url)),
};
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await NodeFSP.rm(root, { recursive: true, force: true });
});

async function fixture(platform: NodeJS.Platform = platformUnderTest) {
  const root = await NodeFSP.realpath(
    await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "hub-setup-sync-")),
  );
  roots.push(root);
  const home = NodePath.join(root, "home");
  const project = NodePath.join(root, "project");
  const state = NodePath.join(root, "state");
  await Promise.all([NodeFSP.mkdir(home), NodeFSP.mkdir(project)]);
  let now = 0;
  let beforeWrite = async () => {};
  const write = async (path: string, value: string) => {
    await NodeFSP.mkdir(NodePath.dirname(path), { recursive: true });
    await NodeFSP.writeFile(path, value);
  };
  const make = () =>
    makeSetupSync(
      state,
      home,
      platform,
      (scope): SetupFiles => {
        const native = nativeFiles(scope, platform, worker);
        return {
          ...native,
          replace(change, journal) {
            return native.replace(change, async (stamp) => {
              await journal(stamp);
              await beforeWrite();
            });
          },
        };
      },
      () => now,
    );
  const skill = (provider: ".claude" | ".agents", name = "review") =>
    NodePath.join(project, provider, "skills", name, "SKILL.md");
  return {
    project,
    state,
    home,
    write,
    skill,
    make,
    guard: (fn: () => Promise<void>) => {
      beforeWrite = fn;
    },
    advance: (delta: number) => {
      now += delta;
    },
    read: async (path: string) => (await nativeFiles(project, platform).read(path))?.text ?? null,
  };
}

describe("agent setup sync", () => {
  it("translates native server, skill companion and prompt files without enabling global sync", async () => {
    const f = await fixture();
    const engine = f.make();
    const claude = NodePath.join(f.project, ".mcp.json");
    await f.write(
      claude,
      JSON.stringify({ mcpServers: { docs: { type: "http", url: "https://docs.example/mcp" } } }),
    );
    await f.write(f.skill(".claude"), "# Review\nCheck the links.");
    await f.write(
      NodePath.join(NodePath.dirname(f.skill(".claude")), "examples.md"),
      "A companion.",
    );
    await f.write(NodePath.join(f.home, ".claude", "commands", "review.md"), "Review the links.");
    const preview = await engine.run("p", f.project, { kind: "preview" });
    expect(preview.enabled).toBe(false);
    expect(preview.preview?.changes.map((change) => change.id)).toEqual([
      "server:docs",
      "skill:review",
      "skill:review",
    ]);
    expect(await f.read(f.skill(".agents"))).toBeNull();
    await engine.run("p", f.project, { kind: "apply", token: preview.preview!.token });
    expect(await f.read(f.skill(".agents"))).toContain("Check the links");
    expect(
      await f.read(NodePath.join(NodePath.dirname(f.skill(".agents")), "examples.md")),
    ).toEqual("A companion.");
    expect(await f.read(NodePath.join(f.project, ".codex", "config.toml"))).toContain(
      "https://docs.example/mcp",
    );
    expect((await engine.run("global", null, { kind: "status" })).enabled).toBe(false);
    expect(
      await nativeFiles(null, "linux").read(
        NodePath.join(f.home, ".codex", "prompts", "review.md"),
      ),
    ).toBeNull();
  });

  it("translates in both directions and keeps user-level prompts in the global scope", async () => {
    const f = await fixture();
    const engine = f.make();
    const claude = NodePath.join(f.project, ".mcp.json");
    const codex = NodePath.join(f.project, ".codex", "config.toml");
    const prompt = NodePath.join(f.home, ".claude", "commands", "review.md");
    const destination = NodePath.join(f.home, ".codex", "prompts", "review.md");
    await f.write(
      claude,
      JSON.stringify({
        mcpServers: { docs: { type: "http", url: "https://docs.example/mcp" } },
      }),
    );
    await f.write(codex, '[mcp_servers.notes]\ncommand = "notes"\nargs = ["--stdio"]\n');
    await f.write(prompt, "Check the links.");
    const project = await engine.run("p", f.project, { kind: "preview" });
    expect(project.preview?.changes.map(({ provider }) => provider)).toEqual([
      "codex",
      "claudeCode",
    ]);
    await engine.run("p", f.project, { kind: "apply", token: project.preview!.token });
    expect(await f.read(claude)).toContain('"docs"');
    expect(await f.read(claude)).toContain('"notes"');
    expect(await f.read(codex)).toContain("[mcp_servers.notes]");
    expect(await f.read(codex)).toContain("[mcp_servers.docs]");
    const globalFiles = nativeFiles(null, "linux");
    expect(await globalFiles.read(destination)).toBeNull();
    const personal = await engine.run("global", null, { kind: "preview" });
    await engine.run("global", null, { kind: "apply", token: personal.preview!.token });
    expect((await globalFiles.read(destination))?.text).toBe("Check the links.");
  });

  it("restarts the five-minute batch window and ignores its own writes", async () => {
    const f = await fixture();
    const engine = f.make();
    const run = (action: Parameters<typeof engine.run>[2]) => engine.run("p", f.project, action);
    const tick = () => engine.tick("p", f.project);
    const preview = await run({ kind: "preview" });
    await run({ kind: "apply", token: preview.preview!.token });
    await f.write(f.skill(".claude"), "First edit");
    await tick();
    expect((await run({ kind: "status" })).deadline).toEqual(DEFAULT_BATCH_MS);
    f.advance(DEFAULT_BATCH_MS - 1);
    await f.write(f.skill(".claude"), "Second edit");
    await tick();
    expect((await run({ kind: "status" })).deadline).toEqual(DEFAULT_BATCH_MS * 2 - 1);
    f.advance(DEFAULT_BATCH_MS);
    await tick();
    expect((await run({ kind: "status" })).status).toBe("syncing");
    expect(await f.read(f.skill(".agents"))).toBeNull();
    f.advance(PREVIEW_MS);
    await tick();
    await tick();
    expect(await f.read(f.skill(".agents"))).toEqual("Second edit");
    expect((await run({ kind: "status" })).status).toBe("synced");
    f.advance(DEFAULT_BATCH_MS);
    await tick();
    expect((await run({ kind: "status" })).preview).toBeNull();
  });

  it("keeps conflicting native versions separate by default", async () => {
    const f = await fixture();
    const engine = f.make();
    await f.write(f.skill(".claude"), "Claude version");
    await f.write(f.skill(".agents"), "Codex version");
    const preview = await engine.run("p", f.project, { kind: "preview" });
    expect(preview.conflicts[0]?.id).toBe("skill:review");
    expect(preview.preview?.changes).toHaveLength(0);
    await engine.run("p", f.project, { kind: "apply", token: preview.preview!.token });
    await engine.run("p", f.project, { kind: "resolve", id: "skill:review", choice: "separate" });
    await f.write(f.skill(".claude"), "New Claude edit");
    const next = await engine.run("p", f.project, { kind: "syncNow" });
    expect(next.preview).toBeNull();
    expect(await f.read(f.skill(".agents"))).toBe("Codex version");
  });

  it("keeps hook definitions inactive until individually approved", async () => {
    const f = await fixture();
    const engine = f.make();
    const source = NodePath.join(f.project, ".claude", "settings.local.json");
    const target = NodePath.join(f.project, ".codex", "hooks.json");
    const hook = (command: string) =>
      JSON.stringify({
        hooks: { SessionStart: [{ hooks: [{ type: "command", command }] }] },
      });
    await f.write(source, hook("echo 'Check format'"));
    const first = await engine.run("p", f.project, { kind: "preview" });
    expect(first.preview?.changes).toHaveLength(0);
    const enabled = await engine.run("p", f.project, {
      kind: "apply",
      token: first.preview!.token,
    });
    expect(await f.read(target)).toBeNull();
    expect(enabled.hooks[0]?.approval).toBe("hook");
    await engine.run("p", f.project, {
      kind: "approveHook",
      token: enabled.preview!.token,
      id: "hook:SessionStart",
    });
    expect(await f.read(target)).toContain("echo 'Check format'");
    await f.write(source, hook("echo 'Check links'"));
    const changed = await engine.run("p", f.project, { kind: "syncNow" });
    expect(changed.hooks[0]?.after.text).toContain("Check links");
    expect(await f.read(target)).not.toContain("Check links");
    await engine.run("p", f.project, {
      kind: "approveHook",
      token: changed.preview!.token,
      id: "hook:SessionStart",
    });
    const undo = await engine.run("p", f.project, { kind: "undo" });
    expect(undo.preview?.changes).toHaveLength(0);
    expect(undo.hooks[0]?.after.text).toContain("Check format");
    expect(await f.read(target)).toContain("Check links");
    await engine.run("p", f.project, {
      kind: "approveHook",
      token: undo.preview!.token,
      id: "hook:SessionStart",
    });
    expect(await f.read(target)).toContain("Check format");
  });

  it("omits credentials in URLs, arguments, unknown fields and companion files", async () => {
    const f = await fixture();
    const engine = f.make();
    const secrets = [
      "fixture-url-secret",
      "fixture-arg-secret",
      "fixture-nested-secret",
      "fixture-file-secret",
    ];
    await f.write(
      NodePath.join(f.project, ".mcp.json"),
      JSON.stringify({
        mcpServers: {
          url: { type: "http", url: `https://docs.example/mcp?token=${secrets[0]}` },
          arg: { command: "docs", args: [`--token=${secrets[1]}`] },
          nested: { command: "docs", unfamiliar: { value: secrets[2] } },
          portable: { command: "docs", args: ["--stdio"] },
        },
      }),
    );
    await f.write(f.skill(".claude"), "Review links");
    await f.write(
      NodePath.join(NodePath.dirname(f.skill(".claude")), "examples.md"),
      `token: ${secrets[3]}`,
    );
    const first = await engine.run("p", f.project, { kind: "preview" });
    expect(first.skips).toHaveLength(4);
    expect(first.preview?.changes.map(({ id }) => id)).toEqual(["server:portable"]);
    const done = await engine.run("p", f.project, { kind: "apply", token: first.preview!.token });
    const files = await NodeFSP.readdir(f.state, { recursive: true });
    const stored = await Promise.all(
      files
        .filter((file) => file.endsWith(".json"))
        .map((file) => NodeFSP.readFile(NodePath.join(f.state, file), "utf8")),
    );
    const emitted = JSON.stringify([
      first,
      done,
      stored,
      await f.read(NodePath.join(f.project, ".codex", "config.toml")),
    ]);
    for (const secret of secrets) expect(emitted).not.toContain(secret);
    expect(await f.read(f.skill(".agents"))).toBeNull();
  });

  it("backs up an entire batch before writing and restores it through the guarded file seam after restart", async () => {
    const f = await fixture();
    const engine = f.make();
    await f.write(f.skill(".claude", "one"), "One");
    await f.write(f.skill(".claude", "two"), "Two");
    f.guard(async () => {
      expect(
        (await NodeFSP.readdir(f.state, { recursive: true })).some((path) =>
          path.includes("backup-"),
        ),
      ).toBe(true);
    });
    const first = await engine.run("p", f.project, { kind: "preview" });
    await engine.run("p", f.project, { kind: "apply", token: first.preview!.token });
    const restarted = f.make();
    const undo = await restarted.run("p", f.project, { kind: "undo" });
    expect(undo.preview?.changes).toHaveLength(2);
    await restarted.run("p", f.project, { kind: "apply", token: undo.preview!.token });
    expect(await f.read(f.skill(".agents", "one"))).toBeNull();
    expect(await f.read(f.skill(".agents", "two"))).toBeNull();
    await restarted.tick("p", f.project);
    f.advance(RETENTION_MS);
    expect((await restarted.run("p", f.project, { kind: "status" })).canUndo).toBe(false);
  });

  it.each(["linux", "darwin"] as const)(
    "edits, deletes and restores an existing file via %s",
    async (platform) => {
      if (platform === "linux" && platformUnderTest !== "linux") return;
      const f = await fixture(platform);
      const engine = f.make();
      const run = (action: Parameters<typeof engine.run>[2]) => engine.run("p", f.project, action);
      const apply = async (kind: "preview" | "syncNow" | "undo") => {
        const proposed = await run({ kind });
        return run({ kind: "apply", token: proposed.preview!.token });
      };
      const source = f.skill(".claude");
      const target = f.skill(".agents");
      await f.write(source, "First version");
      await apply("preview");
      await NodeFSP.chmod(target, 0o640);
      await f.write(source, "New version");
      expect((await apply("syncNow")).skips).toHaveLength(0);
      expect(await f.read(target)).toBe("New version");
      expect((await NodeFSP.stat(target)).mode & 0o777).toBe(0o640);
      await NodeFSP.unlink(source);
      expect((await apply("syncNow")).skips).toHaveLength(0);
      expect(await f.read(target)).toBeNull();
      await apply("undo");
      expect(await f.read(target)).toBe("New version");
      expect((await NodeFSP.stat(target)).mode & 0o777).toBe(0o640);
    },
  );

  it("checks mtime again just before apply and preserves unrelated writes", async () => {
    const f = await fixture();
    const engine = f.make();
    const run = (action: Parameters<typeof engine.run>[2]) => engine.run("p", f.project, action);
    const apply = (view: Awaited<ReturnType<typeof run>>) =>
      run({ kind: "apply", token: view.preview!.token });
    const target = f.skill(".agents");
    await f.write(f.skill(".claude"), "First version");
    await apply(await run({ kind: "preview" }));
    await f.write(f.skill(".claude"), "New version");
    await f.write(f.skill(".claude", "other"), "Independent");
    const preview = await run({ kind: "syncNow" });
    f.guard(() => NodeFSP.utimes(target, 123, 123));
    const result = await apply(preview);
    expect(result.skips).toContainEqual({
      id: "skill:review",
      provider: "codex",
      reason: "changed",
    });
    expect(await f.read(target)).toBe("First version");
    expect(await f.read(f.skill(".agents", "other"))).toBe("Independent");
    const undo = await run({ kind: "undo" });
    f.guard(() => f.write(f.skill(".agents", "other"), "Edited by hand"));
    expect((await apply(undo)).skips).toContainEqual({
      id: "skill:other",
      provider: "codex",
      reason: "changed",
    });
    expect(await f.read(f.skill(".agents", "other"))).toBe("Edited by hand");
  });

  it("refuses a directory symlink swapped in after preview", async () => {
    const f = await fixture();
    const engine = f.make();
    const outside = NodePath.join(f.home, "outside");
    await f.write(NodePath.join(outside, "skills/review/SKILL.md"), "Outside");
    await f.write(f.skill(".claude"), "Portable");
    const preview = await engine.run("p", f.project, { kind: "preview" });
    await NodeFSP.symlink(outside, NodePath.join(f.project, ".agents"), "dir");
    const result = await engine.run("p", f.project, {
      kind: "apply",
      token: preview.preview!.token,
    });
    expect(result.skips).toContainEqual({
      id: "skill:review",
      provider: "codex",
      reason: "protected",
    });
    expect(await NodeFSP.readFile(NodePath.join(outside, "skills/review/SKILL.md"), "utf8")).toBe(
      "Outside",
    );
  });

  it("adds exact MCP tool denials in both directions and reports rules without equivalents", async () => {
    const f = await fixture();
    const engine = f.make();
    const run = (action: Parameters<typeof engine.run>[2]) => engine.run("p", f.project, action);
    const config = NodePath.join(f.project, ".codex/config.toml");
    const settings = NodePath.join(f.project, ".claude/settings.local.json");
    await f.write(
      NodePath.join(f.project, ".mcp.json"),
      JSON.stringify({
        mcpServers: { docs: { type: "http", url: "https://docs.example/mcp" } },
      }),
    );
    await f.write(
      config,
      '[mcp_servers.docs]\nurl = "https://docs.example/mcp"\ndisabled_tools = ["replace"]\n',
    );
    await f.write(
      settings,
      JSON.stringify({
        permissions: { deny: ["mcp__docs__erase"], allow: ["Read"] },
      }),
    );
    const first = await run({ kind: "preview" });
    expect(first.preview?.changes.map(({ id }) => id)).toEqual([
      "permission:mcp__docs__erase",
      "permission:mcp__docs__replace",
    ]);
    expect(first.skips).toContainEqual({
      id: "permission:allow-rule-1",
      provider: "claudeCode",
      reason: "unsupported",
    });
    const applied = await run({ kind: "apply", token: first.preview!.token });
    expect(applied.skips.every(({ reason }) => reason === "unsupported")).toBe(true);
    expect(await f.read(config)).toContain('disabled_tools = [ "replace", "erase" ]');
    expect(JSON.parse((await f.read(settings))!).permissions).toEqual({
      deny: ["mcp__docs__erase", "mcp__docs__replace"],
      allow: ["Read"],
    });
    expect(applied.canUndo).toBe(false);
  });

  it("previews a sanitized agent proposal and applies it with guarded writes", async () => {
    const f = await fixture();
    const engine = f.make();
    const run = (action: Parameters<typeof engine.run>[2]) => engine.run("p", f.project, action);
    await f.write(NodePath.join(f.project, ".claude/commands/review.md"), "Check $ARGUMENTS.");
    const first = await run({ kind: "preview" });
    await run({ kind: "apply", token: first.preview!.token });
    const proposal = await run({
      kind: "proposal",
      id: "prompt:review",
      provider: "codex",
      proposal: JSON.stringify({ kind: "skill", text: "Check the selected notes." }),
    });
    const target = NodePath.join(f.project, ".agents/skills/review/SKILL.md");
    expect(proposal.preview).toMatchObject({
      kind: "proposal",
      changes: [{ after: { path: target, text: "Check the selected notes." } }],
    });
    expect(await f.read(target)).toBeNull();
    await run({ kind: "apply", token: proposal.preview!.token });
    expect(await f.read(target)).toBe("Check the selected notes.");
  });

  it("requires a separate approval to install a proposed hook", async () => {
    const f = await fixture();
    const engine = f.make();
    const run = (action: Parameters<typeof engine.run>[2]) => engine.run("p", f.project, action);
    await f.write(
      NodePath.join(f.project, ".claude/settings.local.json"),
      JSON.stringify({
        hooks: { SessionEnd: [{ hooks: [{ type: "command", command: "echo 'Finished'" }] }] },
      }),
    );
    const first = await run({ kind: "preview" });
    await run({ kind: "apply", token: first.preview!.token });
    const proposal = await run({
      kind: "proposal",
      id: "hook:SessionEnd",
      provider: "codex",
      proposal: JSON.stringify({ event: "SessionStart", command: "echo 'Ready'" }),
    });
    const target = NodePath.join(f.project, ".codex/hooks.json");
    expect(proposal.preview?.changes).toHaveLength(0);
    expect(proposal.hooks).toHaveLength(1);
    await expect(run({ kind: "apply", token: proposal.preview!.token })).rejects.toThrow("stale");
    expect(await f.read(target)).toBeNull();
    await run({ kind: "approveHook", token: proposal.preview!.token, id: "hook:SessionStart" });
    expect(await f.read(target)).toContain("echo 'Ready'");
  });

  it("shows personal and project canonical instruction differences while sync is off", async () => {
    const f = await fixture();
    const engine = f.make();
    const personal = NodePath.join(f.home, ".claude/CLAUDE.md");
    const canonical = NodePath.join(f.project, "AGENTS.md");
    await f.write(personal, "Read the documentation.");
    await f.write(canonical, "Run the checks.");
    await f.write(NodePath.join(f.project, "CLAUDE.md"), "Read the glossary.");
    const global = await engine.run("global", null, { kind: "status", includeInstructions: true });
    const project = await engine.run("p", f.project, { kind: "status", includeInstructions: true });
    expect(global.instructions).toMatchObject([
      {
        source: { path: personal, text: "Read the documentation." },
        canonical: { path: NodePath.join(f.home, "AGENTS.md"), text: null },
      },
    ]);
    expect(project.instructions).toMatchObject([
      {
        source: { text: "Read the glossary." },
        canonical: { path: canonical, text: "Run the checks." },
      },
    ]);
    expect(await f.read(canonical)).toBe("Run the checks.");
  });

  it("checks a local adapter contract before sending sanitized data and previews the proposal", async () => {
    const f = await fixture();
    const seen: string[] = [];
    const server = NodeHttp.createServer((request, response) => {
      request.setEncoding("utf8");
      request.on("data", (chunk: string) => seen.push(chunk));
      request.on("end", () =>
        response.end(JSON.stringify({ proposal: { text: "Check headings." } })),
      );
    });
    try {
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Missing test port");
      const manifest = NodePath.join(f.state, "banneret/setup-adapters/codex.json");
      const register = (contractVersion: number) =>
        f.write(
          manifest,
          JSON.stringify({
            contractVersion,
            capability: "setup-translation",
            provider: "codex",
            providerVersions: ["1.2.3"],
            port: address.port,
          }),
        );
      const platform = platformUnderTest;
      const engine = makeSetupSync(
        f.state,
        f.home,
        platform,
        (root) => nativeFiles(root, platform, worker),
        Date.now,
        localAdapters(f.state, platform, async () => "1.2.3"),
      );
      const run = (action: Parameters<typeof engine.run>[2]) => engine.run("global", null, action);
      await f.write(NodePath.join(f.home, ".claude/commands/review.md"), "Check $ARGUMENTS.");
      const initial = await run({ kind: "preview" });
      await run({ kind: "apply", token: initial.preview!.token });
      const action = { kind: "localAdapter", id: "prompt:review", provider: "codex" } as const;
      await register(2);
      const rejected = await run(action);
      expect(rejected.skips[0]?.detail).toContain("declares contract 2");
      expect(seen).toHaveLength(0);
      await register(1);
      const preview = await run(action);
      const input = JSON.parse(seen.join(""));
      expect(input).toMatchObject({
        contractVersion: 1,
        scope: "personal",
        source: "Check $ARGUMENTS.",
      });
      expect(seen.join("")).not.toContain(f.home);
      const target = NodePath.join(f.home, ".codex/prompts/review.md");
      expect(await f.read(target)).toBeNull();
      await run({ kind: "apply", token: preview.preview!.token });
      expect(await f.read(target)).toBe("Check headings.");
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
