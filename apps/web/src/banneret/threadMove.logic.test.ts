import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { Project } from "../types";
import { endedRoleLines, moveGroups, moveQuestion } from "./threadMove.logic";

const environmentId = "local" as EnvironmentId;
const project = (id: string, title: string, root: string, extra: Partial<Project> = {}) =>
  ({
    environmentId,
    id: id as ProjectId,
    title,
    workspaceRoot: root,
    ...extra,
  }) as Project;
const other = "remote" as EnvironmentId;

it("groups projects by workspace within each machine and preserves archived projects", () => {
  const groups = moveGroups({
    source: other,
    local: environmentId,
    machineName: (id) => (id === environmentId ? "Workshop" : "Studio"),
    workspaces: [
      {
        id: "guild",
        name: "Guild",
        kind: "solo",
        projectKeys: ["path:local:/me/zebra", "path:remote:/other/alpha"],
        updatedAt: "2026-12-01T00:00:00Z",
      },
    ],
    projects: [
      project("b", "Zebra", "/me/zebra"),
      project("a", "Alpha", "/me/alpha", { archivedAt: "2026-12-01T00:00:00Z" }),
      project("scratch", "No project", "/me/scratch", { isScratch: true }),
      project("a", "Remote app", "/other/alpha", { environmentId: other }),
    ],
  });
  expect(
    groups.map((group) => [
      group.name,
      group.isLocal,
      group.scratch?.id,
      group.workspaces.map(({ name, projects }) => [name, projects.map((p) => p.title)]),
    ]),
  ).toEqual([
    [
      "Workshop",
      true,
      "scratch",
      [
        ["Personal", ["Alpha"]],
        ["Guild", ["Zebra"]],
      ],
    ],
    [
      "Studio",
      false,
      undefined,
      [
        ["Personal", []],
        ["Guild", ["Remote app"]],
      ],
    ],
  ]);
});

describe("moveQuestion", () => {
  it("names the roles a move ends, in the words the requirements use", () => {
    const question = moveQuestion({
      threadTitle: "Guild invites",
      targetLabel: "Personal app",
      plan: {
        mode: "move",
        endedRoles: [
          { role: "main", workspace: "Company" },
          { role: "project", project: "App" },
        ],
      },
    });
    expect(question.title).toBe('Move "Guild invites" to Personal app?');
    expect(question.lines).toContain("This thread stops being your main orchestrator for Company.");
    expect(question.lines).toContain("This thread stops being the orchestrator of App.");
    expect(question.confirm).toBe("Move");
  });

  it("offers a copy, and says the original stays", () => {
    const question = moveQuestion({
      threadTitle: "Fix",
      targetLabel: "App",
      plan: { mode: "copy", endedRoles: [] },
    });
    expect(question.confirm).toBe("Copy into project");
    expect(question.lines.join(" ")).toContain("The original stays where it is");
    expect(endedRoleLines([])).toEqual([]);
  });
});
