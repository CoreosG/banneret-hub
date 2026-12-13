// @effect-diagnostics nodeBuiltinImport:off -- disposable home folders and a deterministic clock.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { makeSetupSync } from "./engine.ts";
import { nativeFiles } from "./files.ts";
import { PREVIEW_MS, referenceMarkerPath } from "./model.ts";

const platform = Context.get(Context.empty(), HostProcess.Platform);
const worker = {
  command: Context.get(Context.empty(), HostProcess.ExecutablePath),
  entrypoint: NodeURL.fileURLToPath(new URL("../../bin.ts", import.meta.url)),
};
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await NodeFSP.rm(root, { recursive: true, force: true });
});

async function fixture() {
  const root = await NodeFSP.realpath(
    await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "hub-agents-setting-")),
  );
  roots.push(root);
  const home = NodePath.join(root, "home");
  const state = NodePath.join(root, "state");
  await NodeFSP.mkdir(home);
  let now = 0;
  const make = () =>
    makeSetupSync(
      state,
      home,
      platform,
      (scope) => nativeFiles(scope, platform, worker),
      () => now,
      undefined,
      undefined,
      worker,
    );
  let engine = make();
  const settings = NodePath.join(home, ".claude", "settings.json");
  const write = async (path: string, text: string) => {
    await NodeFSP.mkdir(NodePath.dirname(path), { recursive: true });
    await NodeFSP.writeFile(path, text);
  };
  return {
    home,
    state,
    settings,
    write,
    run: (action: Parameters<typeof engine.run>[2]) => engine.run("global", null, action),
    inProject: (action: Parameters<typeof engine.run>[2]) => engine.run("p", home, action),
    tick: () => engine.tick("global", null),
    restart: () => {
      engine = make();
    },
    advance: (delta: number) => {
      now += delta;
    },
    text: () => NodeFSP.readFile(settings, "utf8").catch(() => null),
  };
}

const original = '{\n  "model": "opus",\n  "env": { "EDITOR": "vim" }\n}\n';
const asked = { options: { instructionFiles: "claude-md-and-agents-md" } };
const saved = { "cc-plugin-agents-md@builtin": asked, "agents-md@builtin": asked };

describe("saving the AGENTS.md setting", () => {
  it("is off until the person previews and applies it, even with sync on", async () => {
    const f = await fixture();
    await f.write(f.settings, original);
    expect((await f.run({ kind: "status", includeInstructions: true })).agentsSetting).toEqual({
      state: "off",
      providers: ["claudeCode"],
    });
    const sync = await f.run({ kind: "preview" });
    await f.run({ kind: "apply", token: sync.preview!.token });
    f.advance(24 * 60 * 60_000);
    await f.tick();
    expect(await f.text()).toBe(original);

    const preview = await f.run({ kind: "agentsSetting", on: true });
    expect(preview.preview).toMatchObject({ kind: "setting", deadline: null });
    expect(preview.preview!.changes.map(({ approval }) => approval)).toEqual(["confirm"]);
    // Nothing applies by itself.
    f.advance(PREVIEW_MS * 10);
    await f.tick();
    expect(await f.text()).toBe(original);
  });

  it("writes it with sync off, keeps every other key, and undoes to the same bytes", async () => {
    const f = await fixture();
    await f.write(f.settings, original);
    const preview = await f.run({ kind: "agentsSetting", on: true });
    const applied = await f.run({ kind: "apply", token: preview.preview!.token });
    expect(JSON.parse((await f.text())!)).toEqual({
      model: "opus",
      env: { EDITOR: "vim" },
      pluginConfigs: saved,
    });
    expect(applied).toMatchObject({
      enabled: false,
      canUndo: true,
      agentsSetting: { state: "saved" },
    });

    f.restart();
    const undo = await f.run({ kind: "undo" });
    expect(undo.preview?.changes.map(({ approval }) => approval)).toEqual(["confirm"]);
    const undone = await f.run({ kind: "apply", token: undo.preview!.token });
    expect(await f.text()).toBe(original);
    expect(undone.agentsSetting?.state).toBe("off");
  });

  it("removes only what it saved, also after the file changed", async () => {
    const f = await fixture();
    await f.write(f.settings, JSON.stringify({ pluginConfigs: { "other@x": { options: {} } } }));
    const on = await f.run({ kind: "agentsSetting", on: true });
    await f.run({ kind: "apply", token: on.preview!.token });
    await f.write(f.settings, JSON.stringify({ ...JSON.parse((await f.text())!), theme: "dark" }));

    f.restart();
    const off = await f.run({ kind: "agentsSetting", on: false });
    await f.run({ kind: "apply", token: off.preview!.token });
    expect(JSON.parse((await f.text())!)).toEqual({
      pluginConfigs: { "other@x": { options: {} } },
      theme: "dark",
    });
  });

  it("leaves the person's own choice alone", async () => {
    const f = await fixture();
    const own = JSON.stringify({
      pluginConfigs: { "agents-md@builtin": { options: { instructionFiles: "claude-md" } } },
    });
    await f.write(f.settings, own);
    for (const on of [true, false]) {
      const view = await f.run({ kind: "agentsSetting", on });
      expect(view.preview).toBeNull();
      expect(view.agentsSetting?.state).toBe("own");
    }
    expect(await f.text()).toBe(own);
  });

  it("neither shows nor writes a file that holds a secret", async () => {
    const f = await fixture();
    const secret = JSON.stringify({
      env: { ANTHROPIC_API_KEY: "sk-ant-api03-0123456789abcdefghij" },
    });
    await f.write(f.settings, secret);
    const view = await f.run({ kind: "agentsSetting", on: true });
    expect(view.preview).toBeNull();
    expect(view.skips).toEqual([
      { id: "setting:AGENTS.md", provider: "claudeCode", reason: "secret" },
    ]);
    expect(JSON.stringify(view)).not.toContain("sk-ant");
    expect(await f.text()).toBe(secret);
  });

  it("refuses on a reference-only machine and in a project", async () => {
    const f = await fixture();
    await expect(f.inProject({ kind: "agentsSetting", on: true })).rejects.toThrow("stale");
    const preview = await f.run({ kind: "agentsSetting", on: true });
    await f.write(referenceMarkerPath(f.state), "");
    await expect(f.run({ kind: "agentsSetting", on: true })).rejects.toThrow("referenceOnly");
    await expect(f.run({ kind: "apply", token: preview.preview!.token })).rejects.toThrow(
      "referenceOnly",
    );
    expect(await f.text()).toBeNull();
  });

  it("does not stop hooks being synced into the same file", async () => {
    const f = await fixture();
    const on = await f.run({ kind: "agentsSetting", on: true });
    await f.run({ kind: "apply", token: on.preview!.token });
    await f.write(
      NodePath.join(f.home, ".codex", "hooks.json"),
      JSON.stringify({
        hooks: { SessionStart: [{ hooks: [{ type: "command", command: "echo 'Ready'" }] }] },
      }),
    );
    const sync = await f.run({ kind: "preview" });
    const applied = await f.run({ kind: "apply", token: sync.preview!.token });
    const hook = applied.hooks.find(({ provider }) => provider === "claudeCode")!;
    await f.run({
      kind: "approveHook",
      token: applied.preview!.token,
      id: hook.id,
      provider: "claudeCode",
    });
    expect(JSON.parse((await f.text())!)).toMatchObject({
      pluginConfigs: saved,
      hooks: { SessionStart: expect.anything() },
    });
  });
});
