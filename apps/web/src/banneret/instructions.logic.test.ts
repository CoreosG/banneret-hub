import type { InstructionsPreviewView, InstructionsView } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { followers, previewModel, savedLabel, sectionStatus } from "./instructions.logic";

const preview: InstructionsPreviewView = {
  id: "p1",
  merged: ["Claude"],
  shared: ["Run the tests.", "Write short commit messages."],
  only: [{ agent: "Claude", lines: ["Use plan mode."] }],
  twice: ["Write short commit messages."],
  skipped: [{ label: "Cursor", reason: "no_file" }],
  files: [
    {
      path: "/home/a/AGENTS.md",
      kind: "source",
      label: "AGENTS.md",
      agent: null,
      before: "- Write short commit messages.\n",
      after: "- Write short commit messages.\n- Run the tests.\n",
    },
    {
      path: "/home/a/.claude/CLAUDE.md",
      kind: "pointer",
      label: "CLAUDE.md",
      agent: "Claude",
      before: "- Run the tests.\n",
      after: "@~/AGENTS.md\n",
    },
    {
      path: "/home/a/.claude/rules/banneret-only.md",
      kind: "rules",
      label: "Claude's own rules",
      agent: "Claude",
      before: null,
      after: "- Use plan mode.\n",
    },
  ],
};

describe("instructions settings", () => {
  it("shows the merge as three plain groups above the file changes", () => {
    const model = previewModel(preview);
    expect(model.summary).toBe(
      "2 files change. Originals are saved first. Files in your projects are not touched.",
    );
    expect(model.sorted).toBe("Your Claude file, sorted");
    expect(model.groups.map((group) => [group.title, group.lines.length])).toEqual([
      ["For every agent", 2],
      ["Only for Claude", 1],
      ["Said twice", 1],
    ]);
    expect(model.groups[2]!.lines).toEqual(["Write short commit messages. (already in AGENTS.md)"]);
    expect(model.files.map((file) => file.title)).toEqual([
      "AGENTS.md · adds 1 line",
      "CLAUDE.md · becomes a pointer",
      "Claude's own rules · new file",
    ]);
    expect(model.notes).toEqual([
      "Cursor reads no personal instructions file, so there is nothing to write for it.",
    ]);
  });

  it("says a project's changes are the person's to commit", () => {
    const model = previewModel(preview, true);
    expect(model.summary).toBe(
      "2 files change. Originals are saved first. Nothing is committed: review the change in git.",
    );
    expect(model.sorted).toBe("This project's Claude file, sorted");
  });

  it("asks for the person when an applied file drifted", () => {
    const view = { state: "applied", drift: [] } as unknown as InstructionsView;
    expect(sectionStatus(view)).toBe("applied");
    expect(
      sectionStatus({
        ...view,
        drift: [{ path: "p", label: "CLAUDE.md", agent: "Claude", state: "edited", added: "x" }],
      }),
    ).toBe("edited");
  });

  it("names who follows the file, and when a backup was saved", () => {
    expect(followers(["Claude"])).toBe("Claude's file points to it.");
    expect(followers(["Claude", "Codex", "OpenCode"])).toBe(
      "Your Claude, Codex and OpenCode files follow it.",
    );
    const saved = new Date(2026, 11, 11, 10, 42).toISOString();
    expect(savedLabel(saved, new Date(2026, 11, 11, 18))).toBe("Saved today at 10:42");
    expect(savedLabel(saved, new Date(2026, 11, 13))).toBe("Saved 11 December");
  });
});
