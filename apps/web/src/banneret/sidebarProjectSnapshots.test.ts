import { selectProjectGroupingSettings } from "@t3tools/client-runtime/state/project-grouping";
import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { describe, expect, it } from "vite-plus/test";

import type { Project } from "../types";
import {
  buildSidebarProjectSnapshots,
  noProjectName,
  orderNoProjectGroups,
} from "./sidebarProjectSnapshots";
import { isWorkspaceScratch } from "./workspaces.logic";

const PC = EnvironmentId.make("pc");
const MAC = EnvironmentId.make("mac");
const WSL = EnvironmentId.make("wsl");
const LABELS: Record<string, string> = { pc: "PC", mac: "Mac", wsl: "WSL" };

function project(
  environmentId: EnvironmentId,
  id: string,
  workspaceRoot: string,
  flags: Pick<Project, "isScratch" | "legacyScratch"> = {},
  title = "No project",
): Project {
  return {
    id: ProjectId.make(id),
    environmentId,
    title,
    workspaceRoot,
    repositoryIdentity: null,
    defaultModelSelection: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    scripts: [],
    ...flags,
  };
}

const groups = (
  projects: ReadonlyArray<Project>,
  primary: EnvironmentId | null = PC,
  labels: Record<string, string> = LABELS,
) =>
  buildSidebarProjectSnapshots({
    projects,
    groupScratchProjects: true,
    settings: selectProjectGroupingSettings(DEFAULT_CLIENT_SETTINGS),
    primaryEnvironmentId: primary,
    resolveEnvironmentLabel: (environmentId) => labels[environmentId] ?? null,
  });

const windowsHome = project(PC, "pc-home", "C:\\Users\\user-a\\.banneret\\scratch", {
  isScratch: true,
});
const windowsLegacy = project(PC, "pc-legacy", "C:\\Users\\user-a\\.t3\\scratch", {
  legacyScratch: true,
});
// The server flags an earlier install's home the same way as T3 Code's old one.
const windowsEarlier = project(PC, "pc-old", "D:\\Users\\user-a\\.banneret\\scratch", {
  legacyScratch: true,
});
const macHome = project(MAC, "mac-home", "/Users/user-a/.banneret/scratch", { isScratch: true });
const macLegacy = project(MAC, "mac-old", "/Users/user-a/.t3/scratch/", { legacyScratch: true });
const wslHome = project(WSL, "wsl-home", "/home/user-a/.banneret/scratch", { isScratch: true });
const code = project(PC, "code", "C:\\work\\code", {}, "code");

describe("isWorkspaceScratch", () => {
  it("follows the server's flags", () => {
    for (const scratch of [windowsHome, windowsLegacy, windowsEarlier, macHome, macLegacy]) {
      expect(isWorkspaceScratch(scratch)).toBe(true);
    }
  });

  it("never reads the path: an unflagged folder named like a scratch root is a project", () => {
    for (const root of [
      "/work/company/.t3/scratch",
      "/Users/user-a/.banneret/scratch",
      "C:\\Users\\user-a\\.BANNERET\\Scratch",
      "C:\\work\\code",
    ]) {
      expect(isWorkspaceScratch(project(PC, "a", root))).toBe(false);
    }
  });
});

describe("buildSidebarProjectSnapshots", () => {
  it("gives each machine one No project group named after it, never a path", () => {
    const result = groups([windowsLegacy, code, macLegacy, windowsEarlier, macHome]);
    expect(result.map((group) => group.displayName)).toEqual([
      "No project · PC",
      "No project · Mac",
      "code",
    ]);
    for (const group of result) expect(group.displayName).not.toMatch(/[\\/]/);
  });

  it("merges every scratch root on a machine and leads with its home", () => {
    const [pc] = groups([windowsLegacy, windowsEarlier, windowsHome]);
    expect(pc!.memberProjects.map((member) => member.id)).toEqual([
      "pc-home",
      "pc-legacy",
      "pc-old",
    ]);
    expect(pc!.workspaceRoot).toBe(windowsHome.workspaceRoot);
    expect(pc!.isScratch).toBe(true);
  });

  it("names the only machine, so a lone Mac still has its heading", () => {
    expect(groups([macHome], MAC).map((group) => group.displayName)).toEqual(["No project · Mac"]);
  });

  it("puts this machine first, then the others by name", () => {
    expect(groups([wslHome, macHome, windowsHome]).map((group) => group.displayName)).toEqual([
      "No project · PC",
      "No project · Mac",
      "No project · WSL",
    ]);
  });

  it("falls back to a plain machine name when a machine has no label", () => {
    expect(groups([windowsHome, macHome], PC, {}).map((group) => group.displayName)).toEqual([
      "No project · This machine",
      "No project · Unnamed machine",
    ]);
  });

  it("keeps a separate label for a project the user titled No project", () => {
    const named = project(PC, "named", "C:\\work\\notes");
    expect(groups([windowsHome, named]).map((group) => group.displayName)).toEqual([
      "No project · PC",
      "No project (project)",
    ]);
  });
});

describe("noProjectName", () => {
  // The sidebar folders and the New thread picker rows share this name.
  const machines = {
    primaryEnvironmentId: PC,
    resolveEnvironmentLabel: (environmentId: EnvironmentId) => LABELS[environmentId] ?? null,
  };

  it("names Windows and macOS scratch roots after their machine, never a path", () => {
    for (const root of [windowsHome, windowsLegacy, macHome, macLegacy]) {
      const name = noProjectName(root.environmentId, machines);
      expect(name).toBe(`No project · ${LABELS[root.environmentId]}`);
      expect(name).not.toContain("scratch");
    }
    expect(groups([windowsHome, macHome]).map((group) => group.displayName)).toEqual([
      noProjectName(PC, machines),
      noProjectName(MAC, machines),
    ]);
  });

  it("falls back to a plain machine name", () => {
    const unlabelled = { ...machines, resolveEnvironmentLabel: () => " " };
    expect(noProjectName(PC, unlabelled)).toBe("No project · This machine");
    expect(noProjectName(MAC, unlabelled)).toBe("No project · Unnamed machine");
  });
});

describe("orderNoProjectGroups", () => {
  it("gathers the No project groups where the first one sorted, this machine first", () => {
    const group = (displayName: string, isScratch: boolean, local = false) => ({
      displayName,
      ...(isScratch ? { isScratch: true as const } : {}),
      environmentPresence: local ? ("local-only" as const) : ("remote-only" as const),
    });
    const ordered = orderNoProjectGroups([
      group("alpha", false),
      group("No project · WSL", true),
      group("beta", false),
      group("No project · PC", true, true),
      group("No project · Mac", true),
    ]);
    expect(ordered.map((entry) => entry.displayName)).toEqual([
      "alpha",
      "No project · PC",
      "No project · Mac",
      "No project · WSL",
      "beta",
    ]);
  });
});
