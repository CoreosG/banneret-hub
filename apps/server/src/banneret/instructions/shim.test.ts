// @effect-diagnostics nodeBuiltinImport:off - disposable home and state folders.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { nativeFiles } from "../setupSync/files.ts";
import { referenceMarkerPath, RETENTION_MS } from "../setupSync/model.ts";
import { makeInstructions, SHIM } from "./shim.ts";
import { targetFor } from "./targets.ts";

const platform = Context.get(Context.empty(), HostProcess.Platform);
const worker = {
  command: Context.get(Context.empty(), HostProcess.ExecutablePath),
  entrypoint: NodeURL.fileURLToPath(new URL("../../bin.ts", import.meta.url)),
};
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await NodeFSP.rm(root, { recursive: true, force: true });
});

async function machine(drivers = ["claudeAgent", "codex", "cursor"]) {
  const root = await NodeFSP.realpath(
    await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "hub-instructions-")),
  );
  roots.push(root);
  const home = NodePath.join(root, "home");
  const state = NodePath.join(root, "state");
  await NodeFSP.mkdir(home);
  const at = (...parts: string[]) => NodePath.join(home, ...parts);
  return {
    state,
    source: at("AGENTS.md"),
    claude: at(".claude", "CLAUDE.md"),
    rules: at(".claude", "rules", "banneret-only.md"),
    codex: at(".codex", "AGENTS.md"),
    override: at(".codex", "AGENTS.override.md"),
    engine: makeInstructions({
      stateDir: state,
      home,
      files: nativeFiles(home, platform, worker),
      supported: true,
      targets: async () => drivers.flatMap((driver) => targetFor(driver, home, undefined) ?? []),
    }),
    read: (file: string) => NodeFSP.readFile(file, "utf8").catch(() => null),
    write: async (file: string, text: string) => {
      await NodeFSP.mkdir(NodePath.dirname(file), { recursive: true });
      await NodeFSP.writeFile(file, text);
    },
  };
}

const now = Date.UTC(2026, 11, 11);
const agents = "- Write short commit messages.\n";
const claude = [
  "- Run the tests before saying it's done.",
  "- Write short commit messages.",
  "- Use plan mode for large changes.",
  "",
].join("\n");

async function seeded() {
  const m = await machine();
  await m.write(m.source, agents);
  await m.write(m.claude, claude);
  await m.write(m.codex, "- Answer briefly.\n");
  return m;
}

async function applied() {
  const m = await seeded();
  const { preview } = await m.engine.preview(now);
  await m.engine.apply(preview!.id, now);
  return m;
}

describe("one instructions file", () => {
  it("previews the merge without writing, then applies it with backups and undoes it", async () => {
    const m = await seeded();
    expect(await m.engine.status(now)).toMatchObject({
      state: "off",
      agents: ["Claude", "Codex"],
      backups: [],
    });
    const { preview } = await m.engine.preview(now);
    expect(preview).toMatchObject({
      merged: ["Claude"],
      shared: ["Run the tests before saying it's done.", "Write short commit messages."],
      only: [{ agent: "Claude", lines: ["Use plan mode for large changes."] }],
      twice: ["Write short commit messages."],
      skipped: [{ label: "Cursor", reason: "no_file" }],
    });
    expect(preview!.files.map((file) => file.label)).toEqual([
      "AGENTS.md",
      "CLAUDE.md",
      "Claude's own rules",
      "Codex's AGENTS.md",
    ]);
    expect(await m.read(m.claude)).toBe(claude);

    const after = await m.engine.apply(preview!.id, now);
    expect(after).toMatchObject({ state: "applied", drift: [], canUndo: true });
    const source = "- Write short commit messages.\n- Run the tests before saying it's done.\n";
    expect(await m.read(m.source)).toBe(source);
    expect(await m.read(m.claude)).toBe(SHIM);
    expect(await m.read(m.rules)).toBe("- Use plan mode for large changes.\n");
    expect(await m.read(m.codex)).toContain("- Answer briefly.\n\n<!-- banneret:copy sha256=");
    expect(after.backups.map((backup) => backup.label)).toEqual([
      "AGENTS.md",
      "CLAUDE.md",
      "Codex's AGENTS.md",
    ]);
    expect((await m.engine.original(m.claude, now)).original).toBe(claude);

    expect(await m.engine.undo(now)).toMatchObject({ state: "undone", left: [] });
    expect(await m.read(m.source)).toBe(agents);
    expect(await m.read(m.claude)).toBe(claude);
    expect(await m.read(m.codex)).toBe("- Answer briefly.\n");
    expect(await m.read(m.rules)).toBeNull();
  });

  it("refuses to apply a preview that no longer matches the disk", async () => {
    const m = await seeded();
    const { preview } = await m.engine.preview(now);
    await m.write(m.claude, `${claude}- One more.\n`);
    await expect(m.engine.apply(preview!.id, now)).rejects.toMatchObject({ reason: "stale" });
    expect(await m.read(m.source)).toBe(agents);
    expect((await m.engine.status(now)).state).toBe("off");
  });

  it("never rewrites an edited pointer, and moves, keeps or drops the added line when asked", async () => {
    const line = "Always show the plan before editing.";
    for (const choice of ["move", "keep", "discard"] as const) {
      const m = await applied();
      await m.write(m.claude, `${SHIM}${line}\n`);
      expect((await m.engine.status(now)).drift).toMatchObject([
        { label: "CLAUDE.md", state: "edited", added: line },
      ]);
      const { preview } = await m.engine.preview(now);
      expect(preview!.files.map((file) => file.label)).not.toContain("CLAUDE.md");

      expect((await m.engine.resolve(m.claude, choice, now)).drift.map((d) => d.state)).toEqual(
        // Moving it changes the shared file, so the copy is now older than it.
        choice === "move" ? ["behind"] : [],
      );
      expect(await m.read(m.claude)).toBe(SHIM);
      expect((await m.read(m.source))!.includes(line)).toBe(choice === "move");
      expect((await m.read(m.rules))!.includes(line)).toBe(choice === "keep");
    }
  });

  it("leaves a file edited since apply when undoing, and names it", async () => {
    const m = await applied();
    await m.write(m.source, "- Rewritten by hand.\n");
    expect(await m.engine.undo(now)).toMatchObject({ state: "undone", left: ["AGENTS.md"] });
    expect(await m.read(m.source)).toBe("- Rewritten by hand.\n");
    expect(await m.read(m.claude)).toBe(claude);
  });

  it("reports a copy that is behind, hidden or deleted, and updates only after another apply", async () => {
    const m = await applied();
    await m.write(m.source, "- New rule.\n");
    expect((await m.engine.status(now)).drift).toMatchObject([
      { label: "Codex's AGENTS.md", state: "behind" },
    ]);
    const { preview } = await m.engine.preview(now);
    expect(preview!.files.map((file) => file.label)).toEqual(["Codex's AGENTS.md"]);
    expect((await m.engine.apply(preview!.id, now)).drift).toEqual([]);
    expect(await m.read(m.codex)).toContain("- New rule.");

    await m.write(m.override, "Mine.\n");
    expect((await m.engine.status(now)).drift).toMatchObject([{ state: "hidden" }]);
    await NodeFSP.rm(m.claude);
    expect((await m.engine.status(now)).drift.map((d) => d.state)).toEqual(["missing", "hidden"]);
    expect(await m.read(m.claude)).toBeNull();
  });

  it("stops offering undo and the backups after 30 days", async () => {
    const m = await applied();
    const later = now + RETENTION_MS + 1;
    expect(await m.engine.status(later)).toMatchObject({
      state: "applied",
      canUndo: false,
      backups: [],
    });
    await expect(m.engine.undo(later)).rejects.toMatchObject({ reason: "stale" });
  });

  it("refuses preview and apply on a reference-only machine", async () => {
    const m = await seeded();
    const { preview } = await m.engine.preview(now);
    await m.write(referenceMarkerPath(m.state), "");
    await expect(m.engine.preview(now)).rejects.toMatchObject({ reason: "refused" });
    await expect(m.engine.apply(preview!.id, now)).rejects.toMatchObject({ reason: "refused" });
    expect(await m.read(m.claude)).toBe(claude);
  });

  it("does not send or change a file that holds a secret, and has nothing to do without text", async () => {
    const m = await machine(["claudeAgent"]);
    await expect(m.engine.preview(now)).rejects.toMatchObject({ reason: "empty" });
    await m.write(m.source, agents);
    const secret = `password = ${"hunter2".repeat(2)}\n`;
    await m.write(m.claude, secret);
    const { preview } = await m.engine.preview(now);
    expect(preview).toMatchObject({
      files: [],
      skipped: [{ label: "CLAUDE.md", reason: "unsafe" }],
    });
    expect(await m.read(m.claude)).toBe(secret);
  });
});
