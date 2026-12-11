// @effect-diagnostics nodeBuiltinImport:off - disposable projects and stand-in executables.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { missedInstructions, sessionHook } from "./sessionHook.ts";

const windows = Context.get(Context.empty(), HostProcess.Platform) === "win32";
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await NodeFSP.rm(root, { recursive: true, force: true });
});

async function project(files: Record<string, string>) {
  const root = await NodeFSP.realpath(
    await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "hub-hook-")),
  );
  roots.push(root);
  const repo = NodePath.join(root, "repo");
  await NodeFSP.mkdir(NodePath.join(repo, ".git"), { recursive: true });
  for (const [name, text] of Object.entries(files)) {
    await NodeFSP.mkdir(NodePath.dirname(NodePath.join(repo, name)), { recursive: true });
    await NodeFSP.writeFile(NodePath.join(repo, name), text);
  }
  return { root, repo };
}

/** A stand-in executable that only says its version. */
async function executable(folder: string, version: string) {
  const path = NodePath.join(folder, `claude-${version}`);
  await NodeFSP.writeFile(path, `#!/bin/sh\necho "${version} (Claude Code)"\n`, { mode: 0o755 });
  return path;
}

const said = async (hook: Awaited<ReturnType<typeof sessionHook>>) =>
  JSON.stringify(await hook!({} as never, undefined, {} as never));

describe("the AGENTS.md files a session would miss", () => {
  it("are all of them for an old version, outermost first", async () => {
    const { repo } = await project({ "AGENTS.md": "Be brief.", "web/AGENTS.md": "Use React." });
    const text = await missedInstructions(NodePath.join(repo, "web"), true);
    expect(text).toContain("Be brief.");
    expect(text!.indexOf("Be brief.")).toBeLessThan(text!.indexOf("Use React."));
  });

  it("are none for a newer version unless one of its own files hides them", async () => {
    const { repo } = await project({ "AGENTS.md": "Be brief." });
    expect(await missedInstructions(repo, false)).toBeUndefined();
    await NodeFSP.writeFile(NodePath.join(repo, "CLAUDE.md"), "Use tabs.");
    expect(await missedInstructions(repo, false)).toContain("Be brief.");
  });

  it("are found when its own file is higher up than any AGENTS.md", async () => {
    const { repo } = await project({ "CLAUDE.md": "Use tabs.", "web/AGENTS.md": "Use React." });
    expect(await missedInstructions(NodePath.join(repo, "web"), false)).toContain("Use React.");
  });

  it("leave out a file its own file already imports", async () => {
    const { repo } = await project({ "AGENTS.md": "Be brief.", "CLAUDE.md": "@AGENTS.md\n" });
    expect(await missedInstructions(repo, true)).toBeUndefined();
  });

  it("are only named when they are too long to hand over", async () => {
    const { repo } = await project({ "AGENTS.md": `- long\n${"word ".repeat(3000)}` });
    const text = await missedInstructions(repo, true);
    expect(text).toContain(`- ${NodePath.join(repo, "AGENTS.md")}`);
    expect(text).not.toContain("word word");
  });

  it.skipIf(windows)("never follow a link out of the project", async () => {
    const { root, repo } = await project({});
    await NodeFSP.writeFile(NodePath.join(root, "private"), "not for the model");
    await NodeFSP.symlink(NodePath.join(root, "private"), NodePath.join(repo, "AGENTS.md"));
    expect(await missedInstructions(repo, true)).toBeUndefined();
  });
});

describe.skipIf(windows)("the session hook", () => {
  it("goes only to a session the setting cannot reach, once", async () => {
    const { root, repo } = await project({ "AGENTS.md": "Be brief.", "CLAUDE.md": "Tabs." });
    const old = await executable(root, "2.1.276");
    const current = await executable(root, "2.1.277");
    const env = { HOME: root };
    expect(
      await sessionHook({ cwd: repo, env, pathToClaudeCodeExecutable: current, settings: {} }),
    ).toBeUndefined();
    const hook = await sessionHook({
      cwd: repo,
      env,
      pathToClaudeCodeExecutable: old,
      settings: {},
    });
    expect(await said(hook)).toContain("Be brief.");
    expect(await said(hook)).toBe("{}");
    // A resumed session still holds it.
    expect(
      await sessionHook({ cwd: repo, env, pathToClaudeCodeExecutable: old, resume: "s1" }),
    ).toBeUndefined();
  });

  it("gives nothing to a session started without the project's files", async () => {
    const { root, repo } = await project({ "AGENTS.md": "Be brief." });
    const old = await executable(root, "2.1.276");
    const options = { cwd: repo, env: { HOME: root }, pathToClaudeCodeExecutable: old };
    expect(await sessionHook(options)).toBeDefined();
    // As a chat run outside the workspace sandbox is started.
    expect(await sessionHook({ ...options, settingSources: [] })).toBeUndefined();
  });

  it("covers a settings file from the launch arguments, unless the person's settings decide", async () => {
    const { root, repo } = await project({ "AGENTS.md": "Be brief.", "CLAUDE.md": "Tabs." });
    const settings = NodePath.join(root, "settings.json");
    await NodeFSP.writeFile(settings, "{}");
    const options = { cwd: repo, env: { HOME: root }, settings };
    expect(await said(await sessionHook(options))).toContain("Be brief.");
    await NodeFSP.writeFile(settings, '{"pluginConfigs":{"x":{"options":{"instructionFiles":1}}}}');
    expect(await sessionHook(options)).toBeUndefined();
  });
});
