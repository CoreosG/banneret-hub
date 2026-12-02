import type { BanneretWorkspace, EnvironmentId, ProjectId } from "@t3tools/contracts";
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
const company: BanneretWorkspace = {
  id: "company",
  name: "Company",
  kind: "enterprise",
  projectKeys: [`path:${environmentId}:/company/app`],
  updatedAt: "2026-12-01T00:00:00Z",
};

describe("moveGroups", () => {
  it("lists Personal first, then each workspace by name, with its projects by name", () => {
    const groups = moveGroups({
      environmentId,
      workspaces: [company],
      projects: [
        project("b", "Zebra", "/me/zebra"),
        project("a", "Alpha", "/me/alpha"),
        project("c", "Company app", "/company/app"),
      ],
    });
    expect(groups.map((group) => [group.name, group.projects.map((p) => p.title)])).toEqual([
      ["Personal", ["Alpha", "Zebra"]],
      ["Company", ["Company app"]],
    ]);
  });

  it("leaves out archived projects, No project and other machines", () => {
    const groups = moveGroups({
      environmentId,
      workspaces: [],
      projects: [
        project("a", "Kept", "/a"),
        project("b", "Archived", "/b", { archivedAt: "2026-12-01T00:00:00Z" }),
        project("s", "No project", "/scratch", { isScratch: true }),
        project("o", "Elsewhere", "/o", { environmentId: "other" as EnvironmentId }),
      ],
    });
    expect(groups.flatMap((group) => group.projects.map((p) => p.title))).toEqual(["Kept"]);
  });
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
