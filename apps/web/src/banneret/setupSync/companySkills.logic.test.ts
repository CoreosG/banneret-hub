import type { ServedSkillFile, ServedSkillsView } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { lineDiff } from "../lineDiff";
import {
  installedSkills,
  installState,
  previewChanges,
  replacedPaths,
  shownVersion,
} from "./companySkills.logic";

const file = (
  skill: string,
  status: ServedSkillFile["status"],
  extra: Partial<ServedSkillFile> = {},
): ServedSkillFile => ({
  skill,
  provider: "claudeCode",
  path: `/home/.claude/skills/${skill}/SKILL.md`,
  status,
  local: null,
  served: null,
  ...extra,
});
const view = (extra: Partial<ServedSkillsView> = {}): ServedSkillsView => ({
  supported: true,
  relayOrigin: "https://relay.example.com",
  state: "up_to_date",
  installedSha: "old",
  offeredSha: "new",
  files: [],
  current: [],
  ...extra,
});

describe("company skills", () => {
  it("previews each file and names only the person's own as replaced", () => {
    const preview = view({
      files: [
        file("add-me", "install"),
        file("mine", "replace"),
        file("tools", "skipped", { reason: "needs_approval" }),
      ],
    });
    expect(previewChanges(preview).map(({ action, note }) => [action, note])).toEqual([
      ["add", undefined],
      ["replace", "Yours is saved first"],
      ["skip", "It asks for tool access of its own"],
    ]);
    expect(replacedPaths(preview)).toEqual(["/home/.claude/skills/mine/SKILL.md"]);
  });

  it("puts a refused download before drift, drift before waiting, and kept before in sync", () => {
    const drift = file("a", "changed");
    const pending = file("b", "update");
    const kept = file("c", "changed", { kept: true });
    expect(installState(view({ files: [drift, pending], rejected: true }))).toBe("behind");
    expect(installState(view({ files: [drift, pending, kept] }))).toBe("drift");
    expect(installState(view({ files: [pending, kept] }))).toBe("updating");
    expect(installState(view({ files: [kept] }))).toBe("kept");
    // A skill the machine will never install does not read as waiting.
    expect(installState(view({ files: [file("d", "skipped")] }))).toBe("inSync");
    expect(shownVersion(view({ rejected: true }))).toBe("old");
    expect(shownVersion(view())).toBe("new");
  });

  it("lists a skill once with every agent that has it", () => {
    expect(
      installedSkills(
        view({
          current: [
            { skill: "review", provider: "claudeCode" },
            { skill: "review", provider: "cursor" },
          ],
          files: [
            file("review", "changed", { provider: "codex", kept: true }),
            file("deploy", "skipped", { reason: "needs_approval" }),
            file("later", "install"),
          ],
        }),
      ),
    ).toEqual([
      {
        skill: "deploy",
        agents: "Claude Code",
        status: "skipped",
        reason: "It asks for tool access of its own.",
      },
      { skill: "review", agents: "Claude Code, Cursor, Codex", status: "keeping" },
    ]);
  });

  it("shows the lines that differ", () => {
    expect(lineDiff("## Approve\nSkim the diff.", "## Approve\nRead the diff.\n")).toEqual([
      "  ## Approve",
      "- Skim the diff.",
      "+ Read the diff.",
    ]);
    expect(lineDiff("same\n", "same")).toEqual([]);
  });
});
