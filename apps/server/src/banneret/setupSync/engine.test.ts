// oxlint-disable effecttsgo/node-builtin-import -- Tests use disposable filesystem trees and a deterministic clock.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { compileSecretPatterns } from "../safety/secretScan.ts";
import { makeSetupSync } from "./engine.ts";
import { nativeFiles, type SetupFiles } from "./files.ts";
import { localAdapters } from "./localAdapters.ts";
import { DEFAULT_BATCH_MS, PREVIEW_MS, RETENTION_MS, fingerprint } from "./model.ts";

const platformUnderTest = Context.get(Context.empty(), HostProcess.Platform);
const worker = {
  command: Context.get(Context.empty(), HostProcess.ExecutablePath),
  entrypoint: NodeURL.fileURLToPath(new URL("../../bin.ts", import.meta.url)),
};
const windows = platformUnderTest === "win32";
// Windows creates file symlinks only in Developer Mode or elevated. Junctions need neither.
const fileSymlinks = await (async () => {
  const folder = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "hub-symlink-"));
  try {
    await NodeFSP.symlink(folder, NodePath.join(folder, "link"), "file");
    return true;
  } catch {
    return false;
  } finally {
    await NodeFSP.rm(folder, { recursive: true, force: true });
  }
})();
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await NodeFSP.rm(root, { recursive: true, force: true });
});

async function fixture(platform: NodeJS.Platform = platformUnderTest, cursorInstalled = false) {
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
  const make = (secrets?: Parameters<typeof makeSetupSync>[6]) =>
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
      undefined,
      secrets,
      worker,
      async () => cursorInstalled,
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

/** A local adapter for a provider the Hub has no profile for, and an engine that reaches it. */
async function exampleAdapter(f: Awaited<ReturnType<typeof fixture>>, translated: string) {
  const seen: string[] = [];
  const server = NodeHttp.createServer((request, response) => {
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => seen.push(chunk));
    request.on("end", () => response.end(JSON.stringify({ proposal: { text: translated } })));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing test port");
  return {
    seen,
    engine: makeSetupSync(
      f.state,
      f.home,
      platformUnderTest,
      (root) => nativeFiles(root, platformUnderTest, worker),
      Date.now,
      localAdapters(f.state, platformUnderTest, async () => null),
      undefined,
      worker,
    ),
    register: (contractVersion: number, item: "prompt" | "skill", paths: object) =>
      f.write(
        NodePath.join(f.state, "banneret/setup-adapters/example.json"),
        JSON.stringify({
          source: "example-adapter",
          description: "Example setup adapter",
          capabilities: ["setupTranslation"],
          contractVersion,
          setupTranslation: {
            provider: "example",
            providerVersions: ["2.0.0"],
            items: [item],
            port: address.port,
            paths,
          },
        }),
      ),
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

describe("agent setup sync", () => {
  it("round-trips a Cursor server edit and restores the original bytes on undo", async () => {
    const f = await fixture(platformUnderTest, true);
    const engine = f.make();
    const run = (action: Parameters<typeof engine.run>[2]) => engine.run("p", f.project, action);
    const cursor = NodePath.join(f.project, ".cursor", "mcp.json");
    const original =
      '\uFEFF{\r\n  "mcpServers": {"docs": {"url": "https://example.invalid/old"}}\r\n}\r\n';
    await f.write(cursor, original);
    const first = await run({ kind: "preview" });
    expect(first.preview?.changes.map(({ provider }) => provider)).toEqual(["claudeCode", "codex"]);
    await run({ kind: "apply", token: first.preview!.token });

    const codex = NodePath.join(f.project, ".codex", "config.toml");
    await f.write(codex, (await f.read(codex))!.replace("/old", "/new"));
    const edit = await run({ kind: "syncNow" });
    expect(edit.preview?.changes.map(({ provider }) => provider)).toEqual(["claudeCode", "cursor"]);
    await run({ kind: "apply", token: edit.preview!.token });
    expect(await f.read(cursor)).toContain("https://example.invalid/new");

    const undo = await run({ kind: "undo" });
    await run({ kind: "apply", token: undo.preview!.token });
    expect(await NodeFSP.readFile(cursor)).toEqual(Buffer.from(original));
    expect(await f.read(codex)).toContain("https://example.invalid/new");
  });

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
    expect(preview.preview?.changes.map((change) => change.id)).toEqual(["server:docs"]);
    expect(await f.read(f.skill(".agents"))).toBeNull();
    const enabled = await engine.run("p", f.project, {
      kind: "apply",
      token: preview.preview!.token,
    });
    expect(await f.read(f.skill(".agents"))).toBeNull();
    expect(enabled.hooks).toHaveLength(2);
    await engine.run("p", f.project, {
      kind: "approveHook",
      token: enabled.preview!.token,
      id: "skill:review",
    });
    expect(await f.read(f.skill(".agents"))).toContain("Check the links");
    expect(
      await f.read(NodePath.join(NodePath.dirname(f.skill(".agents")), "examples.md")),
    ).toEqual("A companion.");
    expect(await f.read(NodePath.join(f.project, ".codex", "config.toml"))).toContain(
      "https://docs.example/mcp",
    );
    expect((await engine.run("global", null, { kind: "status" })).enabled).toBe(false);
    expect(
      await nativeFiles(null, platformUnderTest).read(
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
    const globalFiles = nativeFiles(null, platformUnderTest);
    expect(await globalFiles.read(destination)).toBeNull();
    const personal = await engine.run("global", null, { kind: "preview" });
    const enabled = await engine.run("global", null, {
      kind: "apply",
      token: personal.preview!.token,
    });
    expect(await globalFiles.read(destination)).toBeNull();
    await engine.run("global", null, {
      kind: "approveHook",
      token: enabled.preview!.token,
      id: "prompt:review",
    });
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

  it("measures a changed batch window from the latest edit", async () => {
    const f = await fixture();
    const engine = f.make();
    const run = (action: Parameters<typeof engine.run>[2]) => engine.run("p", f.project, action);
    const preview = await run({ kind: "preview" });
    await run({ kind: "apply", token: preview.preview!.token });
    expect((await run({ kind: "batch", minutes: 20 })).batchMinutes).toBe(20);
    await f.write(f.skill(".claude"), "An edit");
    await engine.tick("p", f.project);
    expect((await run({ kind: "status" })).deadline).toBe(20 * 60_000);
    f.advance(3 * 60_000);
    expect((await run({ kind: "batch", minutes: 10 })).deadline).toBe(10 * 60_000);
    f.advance(7 * 60_000);
    await engine.tick("p", f.project);
    expect((await run({ kind: "status" })).status).toBe("syncing");
  });

  it("never writes on a reference-only machine, in any scope", async () => {
    const f = await fixture();
    const engine = f.make();
    const run = (action: Parameters<typeof engine.run>[2]) => engine.run("p", f.project, action);
    const first = await run({ kind: "preview" });
    await run({ kind: "apply", token: first.preview!.token });
    await f.write(f.skill(".claude"), "An edit");
    await engine.tick("p", f.project);
    f.advance(DEFAULT_BATCH_MS);
    await engine.tick("p", f.project);
    const automatic = await run({ kind: "status" });
    expect(automatic.preview?.kind).toBe("automatic");

    const marked = await engine.run("global", null, {
      kind: "referenceOnly",
      referenceOnly: true,
    });
    expect(marked.referenceOnly).toBe(true);
    f.advance(PREVIEW_MS);
    await engine.tick("p", f.project);
    for (const action of [
      { kind: "preview" },
      { kind: "syncNow" },
      { kind: "apply", token: automatic.preview!.token },
      { kind: "undo" },
    ] as const) {
      await expect(run(action)).rejects.toThrow("referenceOnly");
      // A restarted service reads the same mark.
      await expect(f.make().run("p", f.project, action)).rejects.toThrow("referenceOnly");
    }
    expect(await run({ kind: "status" })).toMatchObject({
      referenceOnly: true,
      preview: null,
      canUndo: false,
    });
    expect(await f.read(f.skill(".agents"))).toBeNull();

    await run({ kind: "referenceOnly", referenceOnly: false });
    await engine.tick("p", f.project);
    expect((await run({ kind: "status" })).status).toBe("pending");
    expect(await f.read(f.skill(".agents"))).toBeNull();
  });

  it("stops the rest of a batch when the machine is marked reference only", async () => {
    const f = await fixture();
    const engine = f.make();
    const run = (action: Parameters<typeof engine.run>[2]) => engine.run("p", f.project, action);
    await f.write(f.skill(".claude", "first"), "First");
    await f.write(f.skill(".claude", "second"), "Second");
    const preview = await run({ kind: "preview" });
    let marked: Promise<unknown> = Promise.resolve();
    f.guard(async () => {
      f.guard(async () => {});
      marked = run({ kind: "referenceOnly", referenceOnly: true });
    });
    await run({ kind: "apply", token: preview.preview!.token });
    await marked;
    const written = await Promise.all(
      ["first", "second"].map((name) => f.read(f.skill(".agents", name))),
    );
    expect(written.filter((text) => text !== null)).toHaveLength(1);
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
    expect(undo.preview?.changes).toHaveLength(0);
    expect(undo.hooks.map(({ id }) => id)).toEqual(["skill:one", "skill:two"]);
    const remaining = await restarted.run("p", f.project, {
      kind: "approveHook",
      id: "skill:one",
      token: undo.preview!.token,
    });
    await restarted.run("p", f.project, {
      kind: "approveHook",
      id: "skill:two",
      token: remaining.preview!.token,
    });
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
      const apply = async (kind: "preview" | "syncNow") => {
        const proposed = await run({ kind });
        return run({ kind: "apply", token: proposed.preview!.token });
      };
      const source = f.skill(".claude");
      const target = f.skill(".agents");
      await f.write(source, "First version");
      await apply("preview");
      // Windows keeps only a read-only attribute, so every writable file reports 0666.
      const mode = windows ? 0o666 : 0o640;
      await NodeFSP.chmod(target, mode);
      await f.write(source, "New version");
      expect((await apply("syncNow")).skips).toHaveLength(0);
      expect(await f.read(target)).toBe("New version");
      expect((await NodeFSP.stat(target)).mode & 0o777).toBe(mode);
      await NodeFSP.unlink(source);
      expect((await apply("syncNow")).skips).toHaveLength(0);
      expect(await f.read(target)).toBeNull();
      const undo = await run({ kind: "undo" });
      await run({ kind: "approveHook", token: undo.preview!.token, id: "skill:review" });
      expect(await f.read(target)).toBe("New version");
      expect((await NodeFSP.stat(target)).mode & 0o777).toBe(mode);
    },
  );

  it("reports a changed file once across undo retries and still restores other files", async () => {
    const f = await fixture();
    const engine = f.make();
    const run = (action: Parameters<typeof engine.run>[2]) => engine.run("p", f.project, action);
    await f.write(f.skill(".claude"), "Original");
    await f.write(f.skill(".claude", "other"), "Independent");
    const first = await run({ kind: "preview" });
    await run({ kind: "apply", token: first.preview!.token });
    await f.write(f.skill(".agents"), "Edited by hand");

    const undo = await run({ kind: "undo" });
    await run({ kind: "cancel", token: undo.preview!.token });
    const retry = await run({ kind: "undo" });
    expect(retry.skips).toEqual([{ id: "skill:review", provider: "codex", reason: "changed" }]);
    expect(retry.hooks.map(({ id }) => id)).toEqual(["skill:other"]);
    expect(await f.read(f.skill(".agents", "other"))).toBe("Independent");
    await run({ kind: "approveHook", token: retry.preview!.token, id: "skill:other" });
    expect(await f.read(f.skill(".agents", "other"))).toBeNull();
    expect(await f.read(f.skill(".agents"))).toBe("Edited by hand");
  });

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
    const restored = await run({
      kind: "approveHook",
      token: undo.preview!.token,
      id: "skill:other",
    });
    expect(restored.skips).toContainEqual({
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
    await NodeFSP.symlink(outside, NodePath.join(f.project, ".agents"), "junction");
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
    let reply: object = { proposal: { text: "Check headings." } };
    const server = NodeHttp.createServer((request, response) => {
      request.setEncoding("utf8");
      request.on("data", (chunk: string) => seen.push(chunk));
      request.on("end", () => response.end(JSON.stringify(reply)));
    });
    try {
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Missing test port");
      const manifest = NodePath.join(f.state, "banneret/setup-adapters/codex.json");
      const register = (contractVersion: number, items = ["prompt"]) =>
        f.write(
          manifest,
          JSON.stringify({
            source: "example-adapter",
            description: "Example setup adapter",
            capabilities: ["setupTranslation"],
            contractVersion,
            setupTranslation: {
              provider: "codex",
              providerVersions: ["1.2.3"],
              items,
              port: address.port,
            },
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
        undefined,
        worker,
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
      await register(1, ["hook"]);
      expect((await run(action)).skips[0]?.detail).toContain("no mapping for this item kind");
      expect(seen).toHaveLength(0);
      await register(1);
      reply = { refusal: "Arguments have no equivalent." };
      expect((await run(action)).skips[0]?.detail).toBe(
        "The local adapter declined this item: Arguments have no equivalent.",
      );
      reply = { proposal: { kind: "skill", text: "Check headings." } };
      expect((await run(action)).skips[0]?.detail).toContain("no mapping for this item kind");
      seen.length = 0;
      reply = { proposal: { text: "Check headings." } };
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
      await expect(run({ kind: "apply", token: preview.preview!.token })).rejects.toThrow("stale");
      await run({ kind: "approveHook", token: preview.preview!.token, id: "prompt:review" });
      expect(await f.read(target)).toBe("Check headings.");
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("translates declared items for a provider only a local adapter knows", async () => {
    const f = await fixture();
    const adapter = await exampleAdapter(f, "Check.");
    const { engine, seen } = adapter;
    const register = (contractVersion: number, prompts = ".example/commands") =>
      adapter.register(contractVersion, "prompt", { personal: { prompts } });
    try {
      const run = (action: Parameters<typeof engine.run>[2]) => engine.run("global", null, action);
      const added = async () =>
        (await run({ kind: "preview" })).skips.filter(({ provider }) => provider === "example");
      await f.write(NodePath.join(f.home, ".claude/commands/review.md"), "Check $ARGUMENTS.");

      await register(2);
      expect((await added())[0]?.detail).toContain("declares contract 2. This machine accepts 1");
      await register(1, ".claude/commands");
      expect((await added())[0]?.detail).toContain("registration is invalid");

      await register(1);
      const first = await run({ kind: "preview" });
      await run({ kind: "apply", token: first.preview!.token });
      expect(await added()).toMatchObject([{ id: "prompt:review", source: "Check $ARGUMENTS." }]);
      const preview = await run({ kind: "localAdapter", id: "prompt:review", provider: "example" });
      const target = NodePath.join(f.home, ".example/commands/review.md");
      expect(preview.hooks.map(({ after }) => after.path)).toEqual([target]);
      expect(seen.join("")).not.toContain(f.home);
      expect(await f.read(target)).toBeNull();
      await run({ kind: "approveHook", token: preview.preview!.token, id: "prompt:review" });
      expect(await f.read(target)).toBe("Check.");
      expect(await added()).toEqual([]);
    } finally {
      await adapter.close();
    }
  });

  it.each(["before translation", "after preview"] as const)(
    "invalidates a setup proposal when the source changes %s",
    async (when) => {
      const f = await fixture();
      const text = (body: string) =>
        `---\nname: review\ndescription: Review a change.\n---\n${body}\n`;
      const adapter = await exampleAdapter(f, text("Check it."));
      try {
        await adapter.register(1, "skill", { project: { skills: ".example/skills" } });
        const run = (action: Parameters<typeof adapter.engine.run>[2]) =>
          adapter.engine.run("p", f.project, action);
        const added = async () =>
          (await run({ kind: "preview" })).skips.filter(({ provider }) => provider === "example");
        await f.write(f.skill(".claude"), text("Check the diff."));
        const first = await run({ kind: "preview" });
        await run({ kind: "apply", token: first.preview!.token });
        expect(await added()).toMatchObject([{ id: "skill:review" }]);

        const target = NodePath.join(f.project, ".example/skills/review/SKILL.md");
        const edit = () => f.write(f.skill(".claude"), text("New instructions."));
        const translate = () =>
          run({ kind: "localAdapter", id: "skill:review", provider: "example" });
        if (when === "before translation") {
          await edit();
          await expect(translate()).rejects.toThrow("stale");
          expect(adapter.seen).toEqual([]);
        } else {
          const preview = await translate();
          await edit();
          await expect(run({ kind: "apply", token: preview.preview!.token })).rejects.toThrow(
            "stale",
          );
        }
        expect(await f.read(target)).toBeNull();
        expect(await f.read(f.skill(".claude"))).toBe(text("New instructions."));
      } finally {
        await adapter.close();
      }
    },
  );

  it("translates a project skill into the folder an added provider declares, and undoes it", async () => {
    const f = await fixture();
    const text = (body: string) =>
      `---\nname: review\ndescription: Review a change.\n---\n${body}\n`;
    const adapter = await exampleAdapter(f, text("Check it."));
    try {
      await adapter.register(1, "skill", { project: { skills: ".example/skills" } });
      const run = (action: Parameters<typeof adapter.engine.run>[2]) =>
        adapter.engine.run("p", f.project, action);
      const added = async () =>
        (await run({ kind: "preview" })).skips.filter(({ provider }) => provider === "example");
      await f.write(f.skill(".claude"), text("Check the diff."));
      const first = await run({ kind: "preview" });
      await run({ kind: "apply", token: first.preview!.token });
      expect(await added()).toMatchObject([{ id: "skill:review" }]);

      const preview = await run({ kind: "localAdapter", id: "skill:review", provider: "example" });
      const target = NodePath.join(f.project, ".example/skills/review/SKILL.md");
      expect(preview.preview?.changes.map(({ after }) => after.path)).toEqual([target]);
      expect(JSON.parse(adapter.seen.join(""))).toMatchObject({ scope: "project" });
      expect(adapter.seen.join("")).not.toContain(f.project);
      expect(await f.read(target)).toBeNull();
      await run({ kind: "apply", token: preview.preview!.token });
      expect(await f.read(target)).toBe(text("Check it."));
      expect(await added()).toEqual([]);

      // Removing a file is approved one at a time.
      const undo = await run({ kind: "undo" });
      expect(undo.hooks.map(({ after }) => after.path)).toEqual([target]);
      await run({ kind: "approveHook", token: undo.preview!.token, id: "skill:review" });
      expect(await f.read(target)).toBeNull();
    } finally {
      await adapter.close();
    }
  });
});

describe("setup sync write safety", () => {
  const skillWith = (value: string) => `---\nname: review\nallowed-tools: ${value}\n---\nReview.\n`;

  it("holds a skill with execution or permission fields for approval on apply and undo", async () => {
    const f = await fixture();
    const engine = f.make();
    const run = (action: Parameters<typeof engine.run>[2]) => engine.run("p", f.project, action);
    const firstSkill = skillWith("Read");
    const nextSkill = "---\nname: review\nhooks:\n  SessionStart: []\n---\nReview.";
    await f.write(f.skill(".agents"), firstSkill);
    await f.write(f.skill(".claude"), firstSkill);
    const first = await run({ kind: "preview" });
    await run({ kind: "apply", token: first.preview!.token });
    await f.write(f.skill(".agents"), nextSkill);
    const pending = await run({ kind: "syncNow" });
    expect(pending.preview?.changes).toHaveLength(0);
    expect(pending.hooks[0]?.after.text).toBe(nextSkill + "\n");
    expect(await f.read(f.skill(".claude"))).toBe(firstSkill);
    await run({ kind: "approveHook", token: pending.preview!.token, id: "skill:review" });
    expect(await f.read(f.skill(".claude"))).toBe(nextSkill + "\n");
    const undo = await run({ kind: "undo" });
    expect(undo.preview?.changes).toHaveLength(0);
    expect(undo.hooks[0]?.after.text).toBe(firstSkill);
    await run({ kind: "approveHook", token: undo.preview!.token, id: "skill:review" });
    expect(await f.read(f.skill(".claude"))).toBe(firstSkill);
  });

  it("holds command frontmatter for approval in sync and undo", async () => {
    const f = await fixture();
    const engine = f.make();
    const run = (action: Parameters<typeof engine.run>[2]) => engine.run("global", null, action);
    const source = NodePath.join(f.home, ".codex/prompts/review.md");
    const target = NodePath.join(f.home, ".claude/commands/review.md");
    const original = skillWith("Read");
    const updated = skillWith("Bash");
    await f.write(source, original);
    await f.write(target, original);
    const first = await run({ kind: "preview" });
    await run({ kind: "apply", token: first.preview!.token });
    await f.write(source, updated);
    const pending = await run({ kind: "syncNow" });
    expect(pending.preview?.changes).toHaveLength(0);
    expect(pending.hooks[0]?.after).toEqual({ path: target, text: updated });
    await expect(run({ kind: "apply", token: pending.preview!.token })).rejects.toThrow("stale");
    expect(await f.read(target)).toBe(original);
    await run({ kind: "approveHook", token: pending.preview!.token, id: "prompt:review" });
    expect(await f.read(target)).toBe(updated);

    const undo = await run({ kind: "undo" });
    expect(undo.preview?.changes).toHaveLength(0);
    expect(undo.hooks[0]?.after).toEqual({ path: target, text: original });
    await run({ kind: "approveHook", token: undo.preview!.token, id: "prompt:review" });
    expect(await f.read(target)).toBe(original);
  });

  it("requires hook approval before editing and undoing an executable skill companion", async () => {
    const f = await fixture();
    const engine = f.make();
    const run = (action: Parameters<typeof engine.run>[2]) => engine.run("p", f.project, action);
    const source = NodePath.join(NodePath.dirname(f.skill(".claude")), "check.txt");
    const target = NodePath.join(NodePath.dirname(f.skill(".agents")), "check.txt");
    const original = "echo original\n";
    const updated = "echo updated\n";
    await f.write(f.skill(".claude"), "Review.");
    await f.write(f.skill(".agents"), "Review.");
    await f.write(source, original);
    await f.write(target, original);
    const first = await run({ kind: "preview" });
    await run({ kind: "apply", token: first.preview!.token });
    await f.write(source, updated);
    await f.write(
      NodePath.join(f.project, ".codex/hooks.json"),
      JSON.stringify({
        hooks: {
          SessionStart: [{ hooks: [{ type: "command", command: `sh "${target}"` }] }],
        },
      }),
    );
    const edit = await run({ kind: "syncNow" });
    expect(edit.preview?.changes).toHaveLength(0);
    expect(edit.hooks).toMatchObject([
      { id: "skill:review", approval: "hook", after: { path: target, text: updated } },
    ]);
    await expect(run({ kind: "apply", token: edit.preview!.token })).rejects.toThrow("stale");
    expect(await f.read(target)).toBe(original);
    await run({ kind: "approveHook", token: edit.preview!.token, id: "skill:review" });
    expect(await f.read(target)).toBe(updated);

    const undo = await run({ kind: "undo" });
    expect(undo.preview?.changes).toHaveLength(0);
    expect(undo.hooks).toMatchObject([
      { id: "skill:review", approval: "hook", after: { path: target, text: original } },
    ]);
    await expect(run({ kind: "apply", token: undo.preview!.token })).rejects.toThrow("stale");
    expect(await f.read(target)).toBe(updated);
    await run({ kind: "approveHook", token: undo.preview!.token, id: "skill:review" });
    expect(await f.read(target)).toBe(original);
  });

  it("holds proposed command frontmatter for approval", async () => {
    const f = await fixture();
    const engine = f.make();
    const run = (action: Parameters<typeof engine.run>[2]) => engine.run("global", null, action);
    const target = NodePath.join(f.home, ".claude/commands/review.md");
    await f.write(NodePath.join(f.home, ".codex/prompts/review.md"), "Check $ARGUMENTS.");
    const first = await run({ kind: "preview" });
    await run({ kind: "apply", token: first.preview!.token });
    const text = skillWith("Bash");
    const pending = await run({
      kind: "proposal",
      id: "prompt:review",
      provider: "claudeCode",
      proposal: JSON.stringify({ text }),
    });
    expect(pending.preview?.changes).toHaveLength(0);
    expect(pending.hooks[0]?.after).toEqual({ path: target, text });
    expect(await f.read(target)).toBeNull();
    await run({ kind: "approveHook", token: pending.preview!.token, id: "prompt:review" });
    expect(await f.read(target)).toBe(text);
  });

  it.each(["proposal", "localAdapter"] as const)(
    "validates skill frontmatter in %s proposals",
    async (kind) => {
      const f = await fixture();
      let text = "---\nname: review\nname: alias\n---\nReview.";
      const engine = makeSetupSync(
        f.state,
        f.home,
        platformUnderTest,
        (root) => nativeFiles(root, platformUnderTest, worker),
        Date.now,
        async () => ({ proposal: JSON.stringify({ kind: "skill", text }) }),
        undefined,
        worker,
      );
      const run = (action: Parameters<typeof engine.run>[2]) => engine.run("global", null, action);
      const propose = () => {
        const item = { id: "prompt:review", provider: "claudeCode" } as const;
        return run(
          kind === "proposal"
            ? { ...item, kind, proposal: JSON.stringify({ kind: "skill", text }) }
            : { ...item, kind },
        );
      };
      await f.write(NodePath.join(f.home, ".codex/prompts/review.md"), "Check $ARGUMENTS.");
      const first = await run({ kind: "preview" });
      await run({ kind: "apply", token: first.preview!.token });
      await expect(propose()).rejects.toThrow("unsupported");
      text = skillWith("Bash");
      const pending = await propose();
      const target = NodePath.join(f.home, ".claude/skills/review/SKILL.md");
      expect(pending.preview?.changes).toHaveLength(0);
      expect(pending.hooks[0]?.after.text).toBe(text);
      expect(await f.read(target)).toBeNull();
      await run({ kind: "approveHook", token: pending.preview!.token, id: "skill:review" });
      expect(await f.read(target)).toBe(text);
    },
  );

  it("withholds matching instructions, prompts, skills and skipped source text under the current policy", async () => {
    const f = await fixture();
    const marker = "fixture-value-that-policy-recognizes";
    const policy = compileSecretPatterns([{ id: "fixture", pattern: marker, ignoreCase: false }]);
    const engine = f.make(async () => policy);
    const run = (action: Parameters<typeof engine.run>[2]) => engine.run("global", null, action);
    await f.write(
      NodePath.join(f.home, ".claude/commands/skipped.md"),
      "Check $ARGUMENTS. " + marker,
    );
    await f.write(NodePath.join(f.home, ".claude/commands/plain.md"), marker);
    await f.write(NodePath.join(f.home, ".claude/skills/review/SKILL.md"), marker);
    await f.write(NodePath.join(f.home, ".claude/CLAUDE.md"), marker);
    const first = await run({ kind: "preview" });
    expect(first.preview?.changes).toHaveLength(0);
    expect(first.skips).toEqual(
      expect.arrayContaining(
        ["prompt:skipped", "prompt:plain", "skill:review"].map((id) => ({
          id,
          provider: "claudeCode",
          reason: "secret",
        })),
      ),
    );
    const enabled = await run({ kind: "apply", token: first.preview!.token });
    const status = await run({ kind: "status", includeInstructions: true });
    expect(status.instructions).toHaveLength(0);
    expect(status.skips).toContainEqual({
      id: "instructions",
      provider: "claudeCode",
      reason: "secret",
    });
    const journal = NodePath.join(f.state, "banneret/setup-sync", fingerprint("global"));
    const records = await Promise.all(
      (await NodeFSP.readdir(journal)).map((file) =>
        NodeFSP.readFile(NodePath.join(journal, file), "utf8"),
      ),
    );
    expect(JSON.stringify([first, enabled, status, records])).not.toContain(marker);
    await expect(
      run({
        kind: "proposal",
        id: "prompt:skipped",
        provider: "codex",
        proposal: '{"text":"Safe"}',
      }),
    ).rejects.toThrow("stale");
  });

  it("keeps a server and its untranslated native deny rule together", async () => {
    const f = await fixture();
    const engine = f.make();
    await f.write(
      NodePath.join(f.project, ".mcp.json"),
      '{"mcpServers":{"docs":{"command":"docs"},"notes":{"command":"notes"}}}',
    );
    await f.write(
      NodePath.join(f.project, ".claude/settings.local.json"),
      JSON.stringify({ permissions: { deny: ["mcp__docs__read(path:*)"] } }),
    );
    const first = await engine.run("p", f.project, { kind: "preview" });
    expect(first.preview?.changes.map(({ id }) => id)).toEqual(["server:notes"]);
    expect(first.skips).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "permission:deny-rule-1",
          server: "docs",
          reason: "unsupported",
        }),
        expect.objectContaining({ id: "server:docs", provider: "codex", reason: "unsupported" }),
      ]),
    );
    await engine.run("p", f.project, { kind: "apply", token: first.preview!.token });
    expect(await f.read(NodePath.join(f.project, ".codex/config.toml"))).not.toContain("docs");
  });

  it.each(["docs", "docs.tools", "docs__tools"])(
    "keeps Codex disabled_tools attached to server %s",
    async (name) => {
      const f = await fixture();
      const engine = f.make();
      await f.write(
        NodePath.join(f.project, ".codex/config.toml"),
        `[mcp_servers."${name}"]\ncommand = "docs"\ndisabled_tools = ["replace"]\n` +
          '[mcp_servers.notes]\ncommand = "notes"\n',
      );
      const first = await engine.run("p", f.project, { kind: "preview" });
      expect(first.preview?.changes.map(({ id }) => id)).toEqual(["server:notes"]);
      expect(first.skips).toContainEqual(
        expect.objectContaining({
          id: `server:${name}`,
          provider: "claudeCode",
          reason: "unsupported",
        }),
      );
      await engine.run("p", f.project, { kind: "apply", token: first.preview!.token });
      expect(JSON.parse((await f.read(NodePath.join(f.project, ".mcp.json")))!).mcpServers).toEqual(
        {
          notes: { command: "notes", args: [] },
        },
      );
    },
  );

  it("blocks every candidate of an ambiguous Claude MCP restriction", async () => {
    const f = await fixture();
    const engine = f.make();
    await f.write(
      NodePath.join(f.project, ".mcp.json"),
      '{"mcpServers":{"docs":{"command":"docs"},"docs__tools":{"command":"docs"}}}',
    );
    await f.write(
      NodePath.join(f.project, ".claude/settings.local.json"),
      '{"permissions":{"deny":["mcp__docs__tools__replace"]}}',
    );
    const first = await engine.run("p", f.project, { kind: "preview" });
    expect(first.preview?.changes).toHaveLength(0);
    expect(first.skips).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "server:docs", reason: "unsupported" }),
        expect.objectContaining({ id: "server:docs__tools", reason: "unsupported" }),
      ]),
    );
  });

  it.each([
    ["both server names", ["docs", "docs__tools"]],
    ["only the server name", ["docs__tools"]],
    ["only the server and tool split", ["docs"]],
  ])("resolves a Claude MCP selector with %s in the inventory", async (_label, names) => {
    const f = await fixture();
    const engine = f.make();
    const config = NodePath.join(f.project, ".codex/config.toml");
    const server = { command: "docs" };
    await f.write(
      NodePath.join(f.project, ".mcp.json"),
      JSON.stringify({ mcpServers: Object.fromEntries(names.map((name) => [name, server])) }),
    );
    await f.write(
      NodePath.join(f.project, ".claude/settings.local.json"),
      '{"permissions":{"deny":["mcp__docs__tools"]}}',
    );
    const first = await engine.run("p", f.project, { kind: "preview" });
    expect(first.preview?.changes).toHaveLength(0);
    for (const name of names) {
      expect(first.skips).toContainEqual(
        expect.objectContaining({ id: `server:${name}`, provider: "codex", reason: "unsupported" }),
      );
    }
    await engine.run("p", f.project, { kind: "apply", token: first.preview!.token });
    expect(await f.read(config)).toBeNull();
  });

  it("blocks candidates found only in the other inventory for a Claude MCP selector", async () => {
    const f = await fixture();
    const engine = f.make();
    await f.write(
      NodePath.join(f.project, ".codex/config.toml"),
      '[mcp_servers.docs__tools]\ncommand = "docs"\n',
    );
    await f.write(
      NodePath.join(f.project, ".claude/settings.local.json"),
      '{"permissions":{"deny":["mcp__docs__tools"]}}',
    );
    const first = await engine.run("p", f.project, { kind: "preview" });
    expect(first.preview?.changes).toHaveLength(0);
    expect(first.skips).toContainEqual(
      expect.objectContaining({
        id: "server:docs__tools",
        provider: "claudeCode",
        reason: "unsupported",
      }),
    );
  });

  it("rechecks the MCP inventories before applying a translated denial", async () => {
    const f = await fixture();
    const engine = f.make();
    const config = NodePath.join(f.project, ".codex/config.toml");
    const settings = NodePath.join(f.project, ".claude/settings.local.json");
    const original = '[mcp_servers.docs]\ncommand = "docs"\ndisabled_tools = ["tools"]\n';
    await f.write(config, original);
    await f.write(
      NodePath.join(f.project, ".mcp.json"),
      '{"mcpServers":{"docs":{"command":"docs"}}}',
    );
    const first = await engine.run("p", f.project, { kind: "preview" });
    expect(first.preview?.changes.map(({ id }) => id)).toEqual(["permission:mcp__docs__tools"]);
    await f.write(config, original + '[mcp_servers.docs__tools]\ncommand = "docs"\n');
    const applied = await engine.run("p", f.project, {
      kind: "apply",
      token: first.preview!.token,
    });
    expect(applied.skips).toContainEqual({
      id: "permission:mcp__docs__tools",
      provider: "claudeCode",
      reason: "changed",
    });
    expect(await f.read(settings)).toBeNull();
  });

  for (const platform of ["linux", "darwin"] as const) {
    it.each([
      ["BOM", "\uFEFF", "\n", "\n"],
      ["CRLF", "", "\r\n", "\r\n"],
      ["no trailing newline", "", "\n", ""],
    ])(`preserves %s through TOML edit and undo via ${platform}`, async (_name, bom, eol, end) => {
      if (platform === "linux" && platformUnderTest !== "linux") return;
      const f = await fixture(platform);
      const engine = f.make();
      const run = (action: Parameters<typeof engine.run>[2]) => engine.run("p", f.project, action);
      const config = NodePath.join(f.project, ".codex/config.toml");
      const source = NodePath.join(f.project, ".mcp.json");
      const original = `${bom}# Original${eol}[mcp_servers.docs]${eol}command = "docs"${end}`;
      const updated =
        original +
        `${end ? "" : eol}[mcp_servers.notes]${eol}command = "notes"${eol}args = []${end}`;
      await f.write(config, original);
      await f.write(
        source,
        '{"mcpServers":{"docs":{"command":"docs"},"notes":{"command":"notes"}}}',
      );
      const first = await run({ kind: "preview" });
      expect(first.preview?.changes[0]?.before.text).toBe(original);
      expect(first.preview?.changes[0]?.after.text).toBe(updated);
      expect((await run({ kind: "apply", token: first.preview!.token })).skips).toHaveLength(0);
      expect(await NodeFSP.readFile(config)).toEqual(Buffer.from(updated));
      const restarted = f.make();
      const undo = await restarted.run("p", f.project, { kind: "undo" });
      expect(undo.preview?.changes[0]?.after.text).toBe(original);
      await restarted.run("p", f.project, { kind: "apply", token: undo.preview!.token });
      expect(await NodeFSP.readFile(config)).toEqual(Buffer.from(original));
    });
  }

  it("preserves the destination Markdown style without replaying the edit", async () => {
    const f = await fixture();
    const engine = f.make();
    const run = (action: Parameters<typeof engine.run>[2]) => engine.run("global", null, action);
    const source = NodePath.join(f.home, ".codex/prompts/review.md");
    const target = NodePath.join(f.home, ".claude/commands/review.md");
    const original = "\uFEFFReview.\r\nOriginal";
    const updated = "\uFEFFReview.\r\nUpdated";
    await f.write(source, "Review.\nOriginal\n");
    await f.write(target, original);
    const first = await run({ kind: "preview" });
    expect(first.conflicts).toHaveLength(0);
    await run({ kind: "apply", token: first.preview!.token });
    await f.write(source, "Review.\nUpdated\n");
    const edit = await run({ kind: "syncNow" });
    expect(edit.hooks[0]?.after.text).toBe(updated);
    await run({ kind: "approveHook", token: edit.preview!.token, id: "prompt:review" });
    expect(await NodeFSP.readFile(target)).toEqual(Buffer.from(updated));
    expect((await run({ kind: "syncNow" })).preview).toBeNull();
    const undo = await run({ kind: "undo" });
    await run({ kind: "approveHook", token: undo.preview!.token, id: "prompt:review" });
    expect(await NodeFSP.readFile(target)).toEqual(Buffer.from(original));
  });

  it("keeps BOM, CRLF and no trailing newline in a rewritten JSON file", async () => {
    const f = await fixture();
    const engine = f.make();
    const run = (action: Parameters<typeof engine.run>[2]) => engine.run("p", f.project, action);
    const config = NodePath.join(f.project, ".mcp.json");
    const original = '\uFEFF{\r\n  "mcpServers": {}\r\n}';
    await f.write(config, original);
    await f.write(
      NodePath.join(f.project, ".codex/config.toml"),
      '[mcp_servers.docs]\ncommand = "docs"\n',
    );
    const first = await run({ kind: "preview" });
    await run({ kind: "apply", token: first.preview!.token });
    const updated = await NodeFSP.readFile(config, "utf8");
    expect(updated).toBe(
      "\uFEFF" +
        JSON.stringify({ mcpServers: { docs: { command: "docs", args: [] } } }, null, 2).replaceAll(
          "\n",
          "\r\n",
        ),
    );
    const undo = await run({ kind: "undo" });
    await run({ kind: "apply", token: undo.preview!.token });
    expect(await NodeFSP.readFile(config)).toEqual(Buffer.from(original));
  });

  it("skips a file with mixed line endings and preserves every byte", async () => {
    const f = await fixture();
    const engine = f.make();
    const run = (action: Parameters<typeof engine.run>[2]) => engine.run("p", f.project, action);
    const config = NodePath.join(f.project, ".mcp.json");
    const original = '\uFEFF{\r\n  "mcpServers": {}\n}';
    await f.write(config, original);
    await f.write(
      NodePath.join(f.project, ".codex/config.toml"),
      '[mcp_servers.docs]\ncommand = "docs"\n',
    );
    const first = await run({ kind: "preview" });
    await run({ kind: "apply", token: first.preview!.token });
    expect(await NodeFSP.readFile(config)).toEqual(Buffer.from(original));
    expect(first.skips).toContainEqual({
      id: "server:docs",
      provider: "claudeCode",
      reason: "mixedLineEndings",
    });
  });

  it("preserves TOML comments and shows the exact resulting whole file for every affected item", async () => {
    const f = await fixture();
    const engine = f.make();
    const config = NodePath.join(f.project, ".codex/config.toml");
    const original = '# Hand written\n\n[mcp_servers.notes] # local\ncommand = "notes"  # keep\n';
    await f.write(config, original);
    await f.write(
      NodePath.join(f.project, ".mcp.json"),
      '{"mcpServers":{"docs":{"command":"docs"},"tasks":{"command":"tasks"}}}',
    );
    const first = await engine.run("p", f.project, { kind: "preview" });
    const diffs = first.preview!.changes.filter(({ provider }) => provider === "codex");
    expect(diffs).toHaveLength(2);
    expect(
      diffs.every(
        ({ before, after }) =>
          before.text === original &&
          after.text?.startsWith(original) &&
          after.text.includes("mcp_servers.docs") &&
          after.text.includes("mcp_servers.tasks"),
      ),
    ).toBe(true);
    await engine.run("p", f.project, { kind: "apply", token: first.preview!.token });
    expect(await f.read(config)).toBe(diffs[0]!.after.text);
    const undo = await f.make().run("p", f.project, { kind: "undo" });
    expect(
      undo.preview?.changes.filter(({ provider }) => provider === "codex").map(({ id }) => id),
    ).toEqual(["server:docs", "server:tasks"]);
  });

  it("skips a TOML server edit when the layout cannot be preserved", async () => {
    const f = await fixture();
    const engine = f.make();
    const run = (action: Parameters<typeof engine.run>[2]) => engine.run("p", f.project, action);
    const config = NodePath.join(f.project, ".codex/config.toml");
    const mcp = NodePath.join(f.project, ".mcp.json");
    const original = 'mcp_servers = { notes = { command = "notes" } } # keep\n';
    await f.write(config, original);
    await f.write(mcp, '{"mcpServers":{"notes":{"command":"notes"}}}');
    const first = await run({ kind: "preview" });
    await run({ kind: "apply", token: first.preview!.token });
    await f.write(mcp, '{"mcpServers":{"notes":{"command":"changed"}}}');
    const next = await run({ kind: "syncNow" });
    expect(next.preview).toBeNull();
    expect(next.skips).toContainEqual({ id: "server:notes", provider: "codex", reason: "format" });
    expect(await f.read(config)).toBe(original);
  });

  it("checks Git tracking at a global destination, including undo", async () => {
    const f = await fixture();
    const engine = f.make();
    const run = (action: Parameters<typeof engine.run>[2]) => engine.run("global", null, action);
    NodeChildProcess.execFileSync("git", ["init", "-q", f.home]);
    const source = NodePath.join(f.home, ".claude/commands/review.md");
    const target = NodePath.join(f.home, ".codex/prompts/review.md");
    await f.write(source, "Review.");
    const first = await run({ kind: "preview" });
    const enabled = await run({ kind: "apply", token: first.preview!.token });
    await run({ kind: "approveHook", token: enabled.preview!.token, id: "prompt:review" });
    NodeChildProcess.execFileSync("git", ["-C", f.home, "add", target]);
    const undo = await run({ kind: "undo" });
    expect(undo.preview?.changes).toHaveLength(0);
    expect(undo.skips).toContainEqual({
      id: "prompt:review",
      provider: "codex",
      reason: "protected",
    });
    expect(await NodeFSP.readFile(target, "utf8")).toBe("Review.");
  });

  it.each(fileSymlinks ? (["hard link", "symlink"] as const) : (["hard link"] as const))(
    "refuses a journal %s before recovering provider files",
    async (kind) => {
      const f = await fixture();
      const engine = f.make();
      await f.write(f.skill(".claude"), "Review.");
      const first = await engine.run("p", f.project, { kind: "preview" });
      await engine.run("p", f.project, { kind: "apply", token: first.preview!.token });
      const dir = NodePath.join(f.state, "banneret/setup-sync", fingerprint("p"));
      const backup = (await NodeFSP.readdir(dir)).find((name) => name.startsWith("backup-"))!;
      const path = NodePath.join(dir, backup);
      const outside = NodePath.join(f.home, "record.json");
      await NodeFSP.rename(path, outside);
      if (kind === "hard link") await NodeFSP.link(outside, path);
      else await NodeFSP.symlink(outside, path);
      await expect(f.make().run("p", f.project, { kind: "undo" })).rejects.toThrow("protected");
      expect(await f.read(f.skill(".agents"))).toBe("Review.");
    },
  );

  it("refuses a journal directory replaced during a provider write", async () => {
    const f = await fixture();
    const engine = f.make();
    const dir = NodePath.join(f.state, "banneret/setup-sync", fingerprint("p"));
    const outside = NodePath.join(f.home, "outside");
    await NodeFSP.mkdir(outside);
    await f.write(f.skill(".claude"), "Review.");
    const first = await engine.run("p", f.project, { kind: "preview" });
    f.guard(async () => {
      await NodeFSP.rename(dir, dir + "-moved");
      await NodeFSP.symlink(outside, dir, "junction");
    });
    await expect(
      engine.run("p", f.project, { kind: "apply", token: first.preview!.token }),
    ).rejects.toThrow(/changed|protected/);
    expect(await NodeFSP.readdir(outside)).toEqual([]);
  });

  it("records identical items as agreed before propagating a later deletion", async () => {
    const f = await fixture();
    const engine = f.make();
    const run = (action: Parameters<typeof engine.run>[2]) => engine.run("p", f.project, action);
    await f.write(f.skill(".claude"), "Same");
    await f.write(f.skill(".agents"), "Same");
    const first = await run({ kind: "preview" });
    await run({ kind: "apply", token: first.preview!.token });
    await NodeFSP.unlink(f.skill(".claude"));
    const next = await run({ kind: "syncNow" });
    expect(next.preview?.changes).toMatchObject([{ provider: "codex", after: { text: null } }]);
  });

  it.each(["separate", "apply", "cancel"] as const)(
    "keeps a parallel edit after a conflict decision (%s)",
    async (choice) => {
      const f = await fixture();
      const engine = f.make();
      const run = (action: Parameters<typeof engine.run>[2]) => engine.run("p", f.project, action);
      await f.write(f.skill(".claude"), "One.");
      await f.write(f.skill(".agents"), "Two.");
      const first = await run({ kind: "preview" });
      await run({ kind: "apply", token: first.preview!.token });
      await f.write(f.skill(".agents", "extra"), "Other work.");
      const decision = await run({
        kind: "resolve",
        id: "skill:review",
        choice: choice === "separate" ? "separate" : "codex",
      });
      if (choice !== "separate") await run({ kind: choice, token: decision.preview!.token });
      await engine.tick("p", f.project);
      f.advance(DEFAULT_BATCH_MS);
      await engine.tick("p", f.project);
      const next = await run({ kind: "status" });
      expect(next.preview?.changes.map((change) => change.id)).toEqual(["skill:extra"]);
    },
  );

  it("keeps unrelated edits and conflicts pending when undoing another skill", async () => {
    const f = await fixture();
    const engine = f.make();
    const run = (action: Parameters<typeof engine.run>[2]) => engine.run("p", f.project, action);
    await f.write(f.skill(".claude", "first"), "First.");
    for (const provider of [".claude", ".agents"] as const) {
      await f.write(f.skill(provider, "shared"), "Original.");
    }
    const first = await run({ kind: "preview" });
    await run({ kind: "apply", token: first.preview!.token });
    await f.write(f.skill(".claude", "shared"), "Edited.");
    await NodeFSP.unlink(f.skill(".agents", "shared"));
    await f.write(f.skill(".agents", "another"), "New.");
    const undo = await run({ kind: "undo" });
    await run({ kind: "approveHook", token: undo.preview!.token, id: "skill:first" });
    expect(await f.read(f.skill(".agents", "first"))).toBeNull();
    const restarted = f.make();
    await restarted.tick("p", f.project);
    f.advance(DEFAULT_BATCH_MS);
    await restarted.tick("p", f.project);
    const next = await restarted.run("p", f.project, { kind: "status" });
    expect(next.conflicts.map((item) => item.id)).toEqual(["skill:shared"]);
    expect(next.preview?.changes.map((item) => item.id)).toEqual(["skill:another"]);
    expect(await f.read(f.skill(".claude", "shared"))).toBe("Edited.");
    expect(await f.read(f.skill(".agents", "shared"))).toBeNull();
  });

  it("keeps a skipped file undoable after restoring another file in the same batch", async () => {
    const f = await fixture();
    const engine = f.make();
    const run = (action: Parameters<typeof engine.run>[2]) => engine.run("p", f.project, action);
    await f.write(f.skill(".claude", "first"), "First.");
    await f.write(f.skill(".claude", "second"), "Second.");
    const first = await run({ kind: "preview" });
    await run({ kind: "apply", token: first.preview!.token });
    const second = f.skill(".agents", "second");
    const moved = NodePath.join(f.home, "held");
    await NodeFSP.rename(second, moved);
    // Either kind of link makes the destination protected.
    await (fileSymlinks ? NodeFSP.symlink(moved, second) : NodeFSP.link(moved, second));
    const undo = await run({ kind: "undo" });
    expect(undo.hooks.map(({ id }) => id)).toEqual(["skill:first"]);
    const done = await run({ kind: "approveHook", token: undo.preview!.token, id: "skill:first" });
    expect(done.canUndo).toBe(true);
    await NodeFSP.unlink(second);
    await NodeFSP.rename(moved, second);
    const retry = await f.make().run("p", f.project, { kind: "undo" });
    expect(retry.hooks.map(({ id }) => id)).toEqual(["skill:second"]);
  });

  it("cancels the open automatic preview and starts the full wait after another edit", async () => {
    const f = await fixture();
    const engine = f.make();
    const run = (action: Parameters<typeof engine.run>[2]) => engine.run("p", f.project, action);
    const first = await run({ kind: "preview" });
    await run({ kind: "apply", token: first.preview!.token });
    await f.write(f.skill(".claude"), "First edit");
    await engine.tick("p", f.project);
    f.advance(DEFAULT_BATCH_MS);
    await engine.tick("p", f.project);
    expect((await run({ kind: "status" })).preview?.kind).toBe("automatic");
    await f.write(f.skill(".claude"), "Edit during preview");
    await engine.tick("p", f.project);
    expect(await run({ kind: "status" })).toMatchObject({
      preview: null,
      deadline: 2 * DEFAULT_BATCH_MS,
      status: "pending",
    });
    f.advance(PREVIEW_MS);
    await engine.tick("p", f.project);
    expect(await f.read(f.skill(".agents"))).toBeNull();
  });

  it("does not read provider files or instructions on an off-state tick or ordinary status", async () => {
    const f = await fixture();
    let reads = 0;
    const engine = makeSetupSync(
      f.state,
      f.home,
      platformUnderTest,
      () => ({
        async list() {
          reads++;
          return [];
        },
        async read() {
          reads++;
          return null;
        },
        async replace() {
          throw new Error("unexpected write");
        },
      }),
      Date.now,
      undefined,
      undefined,
      worker,
    );
    await f.write(NodePath.join(f.home, ".claude/CLAUDE.md"), "Compare me.");
    expect((await engine.run("p", f.project, { kind: "status" })).enabled).toBe(false);
    expect(reads).toBe(0);
    await engine.tick("global", null);
    expect(await engine.run("global", null, { kind: "status" })).toMatchObject({
      enabled: false,
      instructions: [],
    });
    expect((await engine.run("global", null, { kind: "batch", minutes: 1 })).instructions).toEqual(
      [],
    );
    expect(reads).toBe(0);
    expect(
      (await engine.run("global", null, { kind: "status", includeInstructions: true }))
        .instructions,
    ).toHaveLength(1);
  });

  it("checks ownership in both write seams before replacing a version", async () => {
    const f = await fixture();
    const path = f.skill(".claude");
    await f.write(path, "User-owned.");
    for (const platform of [platformUnderTest, "darwin"] as const) {
      const files = nativeFiles(f.project, platform, worker);
      const current = (await files.read(path))!;
      const wrongOwner = { ...current.stamp, uid: (current.stamp.uid + 1) % 2 ** 32 };
      await expect(
        files.replace(
          { path, before: current.text, after: "Other owner", expected: wrongOwner },
          async () => {},
        ),
      ).rejects.toThrow(/ownership|changed/);
      expect(await f.read(path)).toBe("User-owned.");
    }
  });
});

describe.runIf(windows)("setup sync on Windows", () => {
  /**
   * Holds `path` open the way a scanner does: readable by others, not replaceable. The returned
   * function lets go 600 ms after the call.
   */
  async function lock(path: string) {
    const holder = NodeChildProcess.spawn(
      "powershell.exe",
      [
        "-NoProfile",
        "-Command",
        `$f = [IO.File]::Open('${path}', 'Open', 'Read', 'Read'); 'locked'; $null = [Console]::In.ReadLine(); Start-Sleep -Milliseconds 600; $f.Close()`,
      ],
      { stdio: ["pipe", "pipe", "inherit"] },
    );
    const exited = new Promise((resolve) => holder.once("close", resolve));
    await new Promise((resolve) => holder.stdout.once("data", resolve));
    return async () => {
      holder.stdin.end("\n");
      await exited;
    };
  }

  it("waits for another process to release the destination before replacing it", async () => {
    const f = await fixture();
    const path = f.skill(".claude");
    await f.write(path, "Before.");
    const files = nativeFiles(f.project, "win32", worker);
    const current = (await files.read(path))!;
    const release = await lock(path);
    let released: Promise<void> | undefined;
    try {
      await files.replace(
        { path, before: current.text, after: "After.", expected: current.stamp },
        async () => {
          // The worker commits as soon as this returns, so its first attempts meet the lock.
          released = release();
        },
      );
    } finally {
      await (released ?? release());
    }
    expect(await f.read(path)).toBe("After.");
    expect(await NodeFSP.readdir(NodePath.dirname(path))).toEqual(["SKILL.md"]);
  });

  it("leaves a read-only destination untouched", async () => {
    const f = await fixture();
    const path = f.skill(".claude");
    await f.write(path, "Kept.");
    await NodeFSP.chmod(path, 0o444);
    try {
      const files = nativeFiles(f.project, "win32", worker);
      const current = (await files.read(path))!;
      await expect(
        files.replace(
          { path, before: current.text, after: "Replaced.", expected: current.stamp },
          async () => {},
        ),
      ).rejects.toThrow("protected");
      expect(await f.read(path)).toBe("Kept.");
      expect(await NodeFSP.readdir(NodePath.dirname(path))).toEqual(["SKILL.md"]);
    } finally {
      await NodeFSP.chmod(path, 0o666);
    }
  });

  it("accepts an instruction import written with forward slashes", async () => {
    const f = await fixture();
    const canonical = NodePath.join(f.home, "AGENTS.md");
    await f.write(canonical, "Run the checks.");
    await f.write(
      NodePath.join(f.home, ".claude/CLAUDE.md"),
      `@${canonical.replaceAll("\\", "/")}`,
    );
    const view = await f.make().run("global", null, { kind: "status", includeInstructions: true });
    expect(view.instructions).toEqual([]);
  });
});
