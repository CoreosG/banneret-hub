import { ProjectId, type MemoryProviderFilesView } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { importableFiles, noteFiles, otherProjects } from "./memoryFilesView";

const view: MemoryProviderFilesView = {
  matching: true,
  sources: [],
  matches: [
    {
      layer: "workspace",
      key: "checks",
      alsoIn: [{ provider: "Claude", file: "CLAUDE.md", line: 14, sendAnyway: false }],
      sentTo: ["Codex"],
    },
  ],
  links: [
    {
      layer: "personal",
      key: "release-day",
      version: "1",
      provider: "Codex",
      file: "AGENTS.md",
      line: 8,
      state: "current",
      change: null,
    },
  ],
  preview: null,
  imported: null,
};

describe("otherProjects", () => {
  const own = { id: ProjectId.make("own"), title: "Own", current: true };
  const alpha = { id: ProjectId.make("alpha"), title: "Alpha", current: false };

  it("offers a choice only when there is a project other than the one shown", () => {
    expect(otherProjects({ ...view, projects: [own, alpha] })).toEqual([own, alpha]);
    expect(otherProjects({ ...view, projects: [own] })).toEqual([]);
    expect(otherProjects(view)).toEqual([]);
  });
});

describe("noteFiles", () => {
  it("says which agent already has a note and who still gets it", () => {
    expect(noteFiles(view, { key: "checks", scope: "project" }).alsoIn).toEqual([
      { agent: "Claude", place: "CLAUDE.md line 14", others: "Codex", sentAnyway: false },
    ]);
  });

  it("still names the file of a note that no longer follows it", () => {
    const unlinked = [{ layer: "workspace" as const, key: "checks", file: "Alpha · CLAUDE.md" }];
    const after = { ...view, unlinked };
    expect(noteFiles(after, { key: "checks", scope: "project" }).formerFile).toBe(
      "Alpha · CLAUDE.md",
    );
    expect(noteFiles(after, { key: "release-day", scope: "personal" }).formerFile).toBeUndefined();
  });

  it("says nothing about matches while matching is off, and keeps the source link", () => {
    const off = { ...view, matching: false };
    expect(noteFiles(off, { key: "checks", scope: "workspace" }).alsoIn).toEqual([]);
    expect(noteFiles(off, { key: "release-day", scope: "personal" }).link?.line).toBe(8);
  });

  it("keeps a Personal note apart from a workspace note with the same key", () => {
    expect(noteFiles(view, { key: "checks", scope: "personal" }).alsoIn).toEqual([]);
    expect(noteFiles(view, { key: "release-day", scope: "workspace" }).link).toBeUndefined();
  });
});

describe("importableFiles", () => {
  const source = (id: string, learned: boolean, personal = true) => ({
    id,
    provider: "Claude" as const,
    file: id,
    learned,
    personal,
  });

  it("names each file and says where its notes would go", () => {
    expect(importableFiles([source("CLAUDE.md", false, false), source("MEMORY.md", true)])).toEqual(
      [
        { id: "CLAUDE.md", name: "CLAUDE.md", agent: "Claude", where: "this project" },
        {
          id: "MEMORY.md",
          name: "Learned memory",
          agent: "Claude",
          where: "yours · goes to Personal",
        },
      ],
    );
  });

  it("tells two learned files of one agent apart", () => {
    expect(
      importableFiles([source("MEMORY.md", true), source("debugging.md", true)]).map(
        (file) => file.name,
      ),
    ).toEqual(["Learned memory · MEMORY.md", "Learned memory · debugging.md"]);
  });
});
