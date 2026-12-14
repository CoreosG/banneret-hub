import type { BanneretWorkspace, EnvironmentId, ProjectId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { Project } from "../types";
import { movePlaces, planNote, undoTarget } from "./threadMove.logic";

const environmentId = "local" as EnvironmentId;
const other = "remote" as EnvironmentId;
const project = (id: string, title: string, root: string, extra: Partial<Project> = {}) =>
  ({
    environmentId,
    id: id as ProjectId,
    title,
    workspaceRoot: root,
    ...extra,
  }) as Project;
const workspaces: BanneretWorkspace[] = [
  {
    id: "zeta",
    name: "Zeta",
    kind: "solo",
    projectKeys: [],
    updatedAt: "2026-12-01T00:00:00Z",
  },
  {
    id: "guild",
    name: "Guild",
    kind: "solo",
    projectKeys: ["path:local:/co/app", "path:local:/co/web/docs", "path:local:/co/api/docs"],
    updatedAt: "2026-12-01T00:00:00Z",
  },
];
const home = project("scratch", "No project", "/scratch", { isScratch: true });
const website = project("website", "Website", "/me/website");
const projects = [
  home,
  website,
  project("notes", "Notes", "/me/notes"),
  project("old", "Old journal", "/me/old", { archivedAt: "2026-01-01T00:00:00Z" }),
  project("app", "App", "/co/app"),
  project("docs-a", "Docs", "/co/web/docs"),
  project("docs-b", "Docs", "/co/api/docs"),
  project("named", "No project", "/me/named"),
  project("away", "Elsewhere", "/vault/elsewhere", { environmentId: other }),
];
const places = (input: Partial<Parameters<typeof movePlaces>[0]> = {}) =>
  movePlaces({
    environmentId,
    project: website,
    sourceWorkspace: null,
    projects,
    workspaces,
    enabled: () => true,
    canCrossWorkspaces: true,
    ...input,
  });

describe("movePlaces", () => {
  it("lists this machine's places by workspace, No project first, then projects A–Z", () => {
    expect(places().map((group) => [group.name, group.places.map((place) => place.label)])).toEqual(
      [
        ["Default", ["No project", "No project (project)", "Notes", "Website"]],
        ["Guild", ["No project", "App", "Docs", "Docs"]],
        ["Zeta", ["No project"]],
      ],
    );
  });

  it("marks the current place and names the parent folder only where names collide", () => {
    const [personal, guild] = places();
    expect(personal!.places.filter((place) => place.current).map((place) => place.label)).toEqual([
      "Website",
    ]);
    expect(guild!.places.map((place) => place.folder)).toEqual([
      undefined,
      undefined,
      "api",
      "web",
    ]);
  });

  it("moves into another workspace's No project by naming the workspace", () => {
    const [personal, guild] = places();
    expect(personal!.places[0]!.target).toEqual({ projectId: null });
    expect(guild!.places[0]!.target).toEqual({
      projectId: null,
      destinationWorkspace: { environmentId, workspaceId: "guild" },
    });
    expect(guild!.places[1]!.target).toEqual({ projectId: "app" });
  });

  it("checks No project for a No project thread, but offers it to one in an earlier root", () => {
    expect(places({ project: home })[0]!.places[0]!.current).toBe(true);
    const legacy = project("legacy", "No project", "/old/scratch", { legacyScratch: true });
    expect(
      places({ project: legacy, projects: [...projects, legacy] })[0]!.places[0]!.current,
    ).toBe(false);
  });

  it("refuses whole workspaces the person cannot reach or where moves are off", () => {
    const groups = places({
      canCrossWorkspaces: false,
      enabled: (id) => id !== "zeta",
    });
    expect(groups.map((group) => group.reason)).toEqual([
      undefined,
      "Workspace access required",
      "Moving threads is off here",
    ]);
  });
});

describe("undoTarget", () => {
  it("returns a project thread to its project, and a No project thread to its workspace", () => {
    expect(
      undoTarget({
        environmentId,
        project: website,
        sourceWorkspace: null,
        destinationWorkspace: "guild",
      }),
    ).toEqual({ projectId: "website" });
    expect(
      undoTarget({
        environmentId,
        project: home,
        sourceWorkspace: null,
        destinationWorkspace: null,
      }),
    ).toEqual({ projectId: null });
    expect(
      undoTarget({
        environmentId,
        project: home,
        sourceWorkspace: "guild",
        destinationWorkspace: null,
      }),
    ).toEqual({ projectId: null, destinationWorkspace: { environmentId, workspaceId: "guild" } });
  });
});

describe("planNote", () => {
  it("says when a move makes a copy or ends a role, and nothing otherwise", () => {
    expect(planNote({ mode: "copy", endedRoles: [] })).toBe(
      "Copies the conversation. Files stay in the original folder.",
    );
    expect(planNote({ mode: "move", endedRoles: [{ role: "main", workspace: "Default" }] })).toBe(
      "This thread stops being your main orchestrator for Default.",
    );
    expect(planNote({ mode: "move", endedRoles: [] })).toBeUndefined();
    expect(planNote(undefined)).toBeUndefined();
  });
});
