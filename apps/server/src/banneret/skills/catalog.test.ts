// oxlint-disable effecttsgo/node-builtin-import -- exercise the checkout layout in a temporary directory.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import { joinText } from "../agents/join.ts";
import { defaults, defaultsFor, mergeSkills, projectSkills } from "./catalog.ts";

it("resolves layers by scope and keeps the company's locked procedure", () => {
  const baseline = defaults[0]!;
  const company = { ...baseline, layer: "company" };
  const project = { ...baseline, layer: "project" };
  const personal = { ...baseline, layer: "personal" };
  const chosen = (...layers: Parameters<typeof mergeSkills>) =>
    mergeSkills(defaults, ...layers).get(baseline.name);
  expect(chosen([company])).toEqual(company);
  expect(chosen([company], [project])).toEqual(project);
  expect(chosen([company], [project], [personal])).toEqual(personal);
  expect(chosen([{ ...company, locked: true }], [project], [personal])).toMatchObject({
    layer: "company",
    locked: true,
  });
});

it("presents every default as a replaceable example", () => {
  expect(defaults.map((s) => [s.name, s.trust, s.text.split(/\n+/)[4]])).toEqual(
    [
      "answer-a-question",
      "ask-a-human",
      "how-to-write-a-skill",
      "move-a-task",
      "release-a-task",
      "review-a-change",
      "save-memory",
      "start-a-task",
      "take-a-task",
      "using-banneret-hub",
      "write-a-hand-off",
    ].map((name) => [
      name,
      "shipped",
      "Default from Banneret Hub. Replace it with a skill of the same name.",
    ]),
  );
});

it("lists a default only where what it needs is offered", () => {
  const names = (...offered: Array<"tasks" | "memory" | "asks" | "reviews">) =>
    defaultsFor(new Set(offered)).map((s) => s.name);
  const always = ["ask-a-human", "how-to-write-a-skill", "using-banneret-hub"];
  expect(names()).toEqual(always);
  expect(names("memory")).toEqual([...always.slice(0, 2), "save-memory", always[2]]);
  expect(names("tasks")).toHaveLength(8);
  expect(names("asks")).toEqual(["answer-a-question", ...always]);
  expect(names("tasks", "memory", "asks", "reviews")).toHaveLength(defaults.length);
});

it("leaves the take rules to a workspace's own take-a-task", () => {
  const input = {
    company: "Example Company",
    login: "member-a",
    offered: new Set(["banneret_lease_take", "banneret_lease_release"]),
  };
  const rules = ["Tell member-a first.", "pick another task", "Release before your usage runs out"];
  const shipped = joinText(input);
  const own = joinText({ ...input, guides: new Set(["take-a-task"]) });
  for (const rule of rules) {
    expect(shipped).toContain(rule);
    expect(own).not.toContain(rule);
  }
  expect(own).toContain("Call banneret_lease_take and change nothing");
  expect(own).toContain("Read take-a-task with banneret_skills_get and follow it.");
});

// Needs permission to create symlinks (Windows: Developer Mode).
it.skipIf(!symlinksSupported)(
  "loads project procedures from the calling checkout and ignores links out of it",
  async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "hub-skills-"));
    try {
      const folder = NodePath.join(root, "skills", "release");
      await NodeFSP.mkdir(folder, { recursive: true });
      const text = "---\nname: release\ndescription: Release the app.\n---\nCheck the tag.";
      await NodeFSP.writeFile(NodePath.join(folder, "SKILL.md"), text);
      await NodeFSP.symlink(root, NodePath.join(root, "skills", "outside"));
      expect(await projectSkills(root)).toMatchObject([
        { name: "release", text, layer: "project" },
      ]);
    } finally {
      await NodeFSP.rm(root, { recursive: true, force: true });
    }
  },
);
