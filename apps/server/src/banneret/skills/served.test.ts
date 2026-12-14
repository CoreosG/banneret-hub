// oxlint-disable effecttsgo/node-builtin-import -- disposable home and state folders.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { nativeFiles } from "../setupSync/files.ts";
import { bundleShaOf, makeServedSkills, outsideServedSkills, verifyBundle } from "./served.ts";

const platform = Context.get(Context.empty(), HostProcess.Platform);
const worker = {
  command: Context.get(Context.empty(), HostProcess.ExecutablePath),
  entrypoint: NodeURL.fileURLToPath(new URL("../../bin.ts", import.meta.url)),
};
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await NodeFSP.rm(root, { recursive: true, force: true });
});

const skill = (name: string, body: string, header = "") => ({
  name,
  description: `The ${name} procedure.`,
  text: `---\nname: ${name}\ndescription: The ${name} procedure.\n${header}---\n${body}\n`,
  locked: false,
});
const bundle = (...skills: Array<ReturnType<typeof skill>>) =>
  verifyBundle({ skills, bundleSha: bundleShaOf(skills) });

async function machine() {
  const root = await NodeFSP.realpath(
    await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "hub-served-skills-")),
  );
  roots.push(root);
  const home = NodePath.join(root, "home");
  await NodeFSP.mkdir(home);
  const path = (name: string, folder = ".claude") =>
    NodePath.join(home, folder, "skills", name, "SKILL.md");
  return {
    path,
    home,
    state: NodePath.join(root, "state"),
    engine: makeServedSkills(
      NodePath.join(root, "state"),
      home,
      nativeFiles(null, platform, worker),
    ),
    read: (file: string) => NodeFSP.readFile(file, "utf8").catch(() => null),
    write: async (file: string, text: string) => {
      await NodeFSP.mkdir(NodePath.dirname(file), { recursive: true });
      await NodeFSP.writeFile(file, text);
    },
  };
}

const relay = "https://relay.example.com";

describe("served skills", () => {
  it("installs after a preview that writes nothing, follows the set, and removes what left it", async () => {
    const m = await machine();
    const first = bundle(skill("alpha", "One."), skill("beta", "Two."));
    const preview = await m.engine.preview(["claudeCode", "codex"], first);
    expect(preview.files.map((file) => file.status)).toEqual(Array(4).fill("install"));
    expect(await m.read(m.path("alpha"))).toBeNull();
    expect(await m.engine.saved()).toBeNull();

    await m.engine.offer(relay, first, ["claudeCode", "codex"]);
    expect(await m.engine.apply()).toMatchObject({
      state: "up_to_date",
      installedSha: first.bundleSha,
      files: [],
    });
    expect(await m.read(m.path("alpha", ".agents"))).toBe(first.skills[0]!.text);
    const localSync = outsideServedSkills(
      m.state,
      m.home,
      platform,
    )(nativeFiles(null, platform, worker));
    await expect(localSync.read(m.path("alpha"))).rejects.toThrow("protected");
    expect(await localSync.read(m.path("mine"))).toBeNull();

    const second = bundle(skill("alpha", "One, revised."));
    expect(await m.engine.offer(relay, second)).toMatchObject({
      state: "outdated",
      installedSha: first.bundleSha,
    });
    expect(await m.read(m.path("alpha"))).toBe(first.skills[0]!.text);
    expect(await m.engine.apply()).toMatchObject({
      state: "up_to_date",
      installedSha: second.bundleSha,
    });
    expect(await m.read(m.path("alpha"))).toBe(second.skills[0]!.text);
    expect(await m.read(m.path("beta"))).toBeNull();
  });

  it("reports a local edit as drift, keeps it, and replaces it only when asked", async () => {
    const m = await machine();
    await m.engine.offer(relay, bundle(skill("alpha", "One.")), ["claudeCode"]);
    await m.engine.apply();
    await m.write(m.path("alpha"), "My own version.\n");

    const next = bundle(skill("alpha", "One, revised."));
    await m.engine.offer(relay, next);
    expect(await m.engine.apply()).toMatchObject({
      state: "changed",
      files: [{ status: "changed", local: "My own version.\n", served: next.skills[0]!.text }],
    });
    expect(await m.read(m.path("alpha"))).toBe("My own version.\n");

    // Keeping it holds until the company changes the skill again.
    expect(await m.engine.keepMine(m.path("alpha"))).toMatchObject({
      state: "changed",
      files: [{ status: "changed", kept: true }],
    });
    const later = bundle(skill("alpha", "One, again."));
    expect((await m.engine.offer(relay, later)).files[0]).not.toHaveProperty("kept");
    await m.engine.offer(relay, next);

    expect(await m.engine.takeLatest(m.path("alpha"))).toMatchObject({
      state: "up_to_date",
      files: [],
    });
    expect(await m.read(m.path("alpha"))).toBe(next.skills[0]!.text);
    const backups = NodePath.join(m.state, "banneret", "served-skills-backups");
    const [backup] = await NodeFSP.readdir(backups);
    expect(await m.read(NodePath.join(backups, backup!))).toBe("My own version.\n");
  });

  it("reserves locked company paths for opted-in providers before the Hub writes them", async () => {
    const m = await machine();
    const path = m.path("alpha");
    const ownText = "Local copy.\n";
    await m.write(path, ownText);
    const local = outsideServedSkills(
      m.state,
      m.home,
      platform,
    )(nativeFiles(null, platform, worker));
    const original = await local.read(path);
    expect(original?.text).toBe(ownText);
    const set = bundle(
      { ...skill("alpha", "Company rules."), locked: true },
      skill("beta", "Optional."),
    );
    await m.engine.offer(relay, set, ["claudeCode"]);
    await expect(local.read(path)).rejects.toThrow("protected");
    const windows = outsideServedSkills(
      m.state,
      m.home,
      "win32",
    )(nativeFiles(null, platform, worker));
    await expect(windows.read(path.toUpperCase())).rejects.toThrow("protected");
    expect(await local.read(m.path("alpha", ".agents"))).toBeNull();
    expect(await local.read(m.path("beta"))).toBeNull();
    expect(await m.engine.apply()).toMatchObject({ state: "changed" });
    await expect(
      local.replace(
        { path, before: ownText, after: "From another provider.\n", expected: original!.stamp },
        async () => {},
      ),
    ).rejects.toThrow("protected");
    expect(await m.read(path)).toBe(ownText);
    await m.engine.disable();
    expect((await local.read(path))?.text).toBe(ownText);
  });

  it("never overwrites the person's own skill, and turning it off puts back only its own writes", async () => {
    const m = await machine();
    await m.write(m.path("alpha"), "Mine before the company's.\n");
    await m.engine.offer(relay, bundle(skill("alpha", "One."), skill("beta", "Two.")), [
      "claudeCode",
    ]);
    expect(await m.engine.apply()).toMatchObject({
      state: "changed",
      files: [{ skill: "alpha", status: "changed" }],
    });
    expect(await m.read(m.path("alpha"))).toBe("Mine before the company's.\n");

    await m.engine.disable();
    expect(await m.read(m.path("alpha"))).toBe("Mine before the company's.\n");
    expect(await m.read(m.path("beta"))).toBeNull();
    expect(await m.engine.saved()).toBeNull();
  });

  it("replaces the person's own skill only where the preview said so, and puts it back", async () => {
    const m = await machine();
    await m.write(m.path("alpha"), "Mine before the company's.\n");
    await m.write(m.path("beta"), "Also mine.\n");
    const set = bundle(skill("alpha", "One."), skill("beta", "Two."));
    expect((await m.engine.preview(["claudeCode"], set)).files.map((file) => file.status)).toEqual([
      "replace",
      "replace",
    ]);

    await m.engine.offer(relay, set, ["claudeCode"], [m.path("alpha")]);
    expect(await m.engine.apply()).toMatchObject({
      state: "changed",
      files: [{ skill: "beta", status: "changed" }],
      current: [{ skill: "alpha", provider: "claudeCode" }],
    });
    expect(await m.read(m.path("alpha"))).toBe(set.skills[0]!.text);
    expect(await m.read(m.path("beta"))).toBe("Also mine.\n");
    const backups = NodePath.join(m.state, "banneret", "served-skills-backups");
    const [backup] = await NodeFSP.readdir(backups);
    expect(await m.read(NodePath.join(backups, backup!))).toBe("Mine before the company's.\n");

    await m.engine.disable();
    expect(await m.read(m.path("alpha"))).toBe("Mine before the company's.\n");
    expect(await m.read(m.path("beta"))).toBe("Also mine.\n");
  });

  it("writes no provider file on a machine marked reference only", async () => {
    const m = await machine();
    await m.engine.offer(relay, bundle(skill("alpha", "One.")), ["claudeCode"]);
    await m.engine.apply();
    await m.write(NodePath.join(m.state, "banneret", "reference-only"), "");

    const next = bundle(skill("alpha", "One, revised."));
    await m.engine.offer(relay, next);
    expect(await m.engine.apply()).toMatchObject({ state: "outdated" });
    await m.engine.disable();
    expect(await m.read(m.path("alpha"))).toBe(skill("alpha", "One.").text);
  });

  it("refuses a set that does not match its hash and skips a skill that grants itself tools", async () => {
    const honest = skill("alpha", "One.");
    expect(() =>
      verifyBundle({ skills: [skill("alpha", "Changed.")], bundleSha: bundleShaOf([honest]) }),
    ).toThrow("does not match its hash");
    const escaping = { ...honest, name: "../alpha" };
    expect(() =>
      verifyBundle({ skills: [escaping], bundleSha: bundleShaOf([escaping]) }),
    ).toThrow();

    const m = await machine();
    await m.engine.offer(
      relay,
      bundle(
        skill("tools", "Run it.", "allowed-tools: Bash\n"),
        skill("inline", "Today is !`date`."),
      ),
      ["claudeCode"],
    );
    expect(await m.engine.apply()).toMatchObject({
      state: "outdated",
      installedSha: null,
      files: [
        { skill: "tools", status: "skipped", reason: "needs_approval" },
        { skill: "inline", status: "skipped", reason: "needs_approval" },
      ],
    });
    expect(await m.read(m.path("tools"))).toBeNull();
    expect(await m.read(m.path("inline"))).toBeNull();
  });
});
